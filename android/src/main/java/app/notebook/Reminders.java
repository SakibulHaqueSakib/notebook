package app.notebook;

import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;
import java.util.Iterator;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Reminders that come with the app closed. The page works them out and hands over the whole list
 * (src/android/reminders.ts; `Reminder[]` of src/shared/types.ts, the next first). It is kept here, in
 * the app's own settings, with what was shown. Android wakes this receiver for each alarm, after a
 * restart of the phone, an update of the app, and a change of its clock or time zone.
 */
public final class Reminders extends BroadcastReceiver {
  /** What a tap on a notification asks of MainActivity. */
  static final String TAPPED = "app.notebook.REMINDER";
  private static final String CHANNEL = "reminders";
  /** Android keeps only so many alarms of an app: the next ones, and the rest when one of these rings. */
  private static final int ALARMS = 50;
  /** An alarm, or a restart, this much after the time: not shown any more. */
  private static final long TOO_LATE = 15 * 60_000;
  /** Longer than the list looks ahead. */
  private static final long FORGET = 40L * 24 * 60 * 60_000;
  /** This process has set the alarms. Android drops them when it force-stops the app. */
  private static boolean armed;

  @Override
  public void onReceive(Context context, Intent intent) { ring(context); }

  private static SharedPreferences kept(Context context) {
    return context.getSharedPreferences("reminders", Context.MODE_PRIVATE);
  }

  /** The whole new list from the page. What it has as due, it wants shown now, however long ago that was. */
  static synchronized void set(Context context, String list) {
    boolean same = list.equals(kept(context).getString("list", "[]"));
    if (!same) kept(context).edit().putString("list", list).commit();
    show(context, Long.MAX_VALUE);
    if (!same || !armed) arm(context);
  }

  private static synchronized void ring(Context context) {
    show(context, TOO_LATE);
    arm(context);
  }

  /** What is due, was not shown, and is less than `late` behind. */
  private static void show(Context context, long late) {
    // Not marked as shown: it can still come when notifications are allowed.
    if (!allowed(context)) return;
    long now = System.currentTimeMillis();
    try {
      JSONArray list = new JSONArray(kept(context).getString("list", "[]"));
      JSONObject shown = new JSONObject(kept(context).getString("shown", "{}"));
      boolean news = false;
      for (int i = 0; i < list.length(); i++) {
        JSONObject one = list.getJSONObject(i);
        String id = one.getString("id");
        long at = one.getLong("at");
        if (at > now || now - at >= late || shown.has(id)) continue;
        post(context, id, one.getString("title"), one.getString("text"),
            one.has("date") ? one.getString("date") : null, one.has("noteId") ? one.getString("noteId") : null);
        shown.put(id, at);
        news = true;
      }
      if (!news) return;
      for (Iterator<String> ids = shown.keys(); ids.hasNext(); ) if (now - shown.getLong(ids.next()) > FORGET) ids.remove();
      kept(context).edit().putString("shown", shown.toString()).commit();
    } catch (JSONException error) { Log.e("Notebook", "Reminders cannot be read.", error); }
  }

  /** Alarms for the next ones; those set before are replaced or taken away. */
  private static void arm(Context context) {
    AlarmManager alarms = context.getSystemService(AlarmManager.class);
    // Without the permission (Android 12, where the user can take it away) a few minutes late.
    boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
    long now = System.currentTimeMillis();
    int set = 0;
    try {
      JSONArray list = new JSONArray(kept(context).getString("list", "[]"));
      for (int i = 0; i < list.length() && set < ALARMS; i++) {
        long at = list.getJSONObject(i).getLong("at");
        if (at <= now) continue;
        PendingIntent ring = alarm(context, set++, 0);
        if (exact) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
      }
    } catch (JSONException error) { Log.e("Notebook", "Reminders cannot be read.", error); }
    for (; set < ALARMS; set++) {
      PendingIntent old = alarm(context, set, PendingIntent.FLAG_NO_CREATE);
      if (old != null) alarms.cancel(old);
    }
    armed = true;
  }

  private static PendingIntent alarm(Context context, int number, int flags) {
    return PendingIntent.getBroadcast(context, number, new Intent(context, Reminders.class), flags | PendingIntent.FLAG_IMMUTABLE);
  }

  private static boolean allowed(Context context) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
    return manager.areNotificationsEnabled() && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
  }

  private static void post(Context context, String id, String title, String text, String date, String noteId) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH));
    Intent open = new Intent(context, MainActivity.class).setAction(TAPPED).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .putExtra("date", date).putExtra("noteId", noteId);
    PendingIntent tap = PendingIntent.getActivity(context, id.hashCode(), open,
        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    manager.notify(id, 0, new Notification.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.reminder)
        .setContentTitle(title)
        .setContentText(text)
        .setStyle(new Notification.BigTextStyle().bigText(text))
        .setCategory(Notification.CATEGORY_REMINDER)
        .setContentIntent(tap)
        .setAutoCancel(true)
        .build());
  }

  /** One now, to see that they come. False: Android does not let the app show any. */
  static boolean tryOne(Context context) {
    if (!allowed(context)) return false;
    post(context, "try", "Notebook", "Reminders come like this.", null, null);
    return true;
  }

  /** `restricted`: Android does not let the app work unseen. `optimised`: it may hold it back to save power. */
  static String held(Context context) {
    if (context.getSystemService(ActivityManager.class).isBackgroundRestricted()) return "restricted";
    return context.getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(context.getPackageName()) ? "" : "optimised";
  }
}

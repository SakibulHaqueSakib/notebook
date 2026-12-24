package app.notebook;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;

/**
 * Sign-in in the phone's browser, never in our window: the user sees whose page it is, and the app never
 * sees the password. It comes back as `app.notebook://signin?...` (the manifest). That a sign-in is
 * waiting is kept on the disk: Android may stop the app while the browser is in front.
 */
final class SignIn {
  private static final String WAITING = "waiting";

  private final MainActivity activity;
  private final SharedPreferences kept;
  private String answer = "";

  SignIn(MainActivity activity) {
    this.activity = activity;
    kept = activity.getSharedPreferences("signin", Context.MODE_PRIVATE);
  }

  private void waiting(boolean now) { kept.edit().putBoolean(WAITING, now).commit(); }

  /** False: no browser, or not a sign-in page. */
  boolean open(String address) {
    if (!Hosts.allows(address, BuildConfig.TEST_HOST)) return false;
    // This one extra makes it a tab over the app in browsers that have them; others open as always.
    Bundle tab = new Bundle();
    tab.putBinder("android.support.customtabs.extra.SESSION", null);
    synchronized (this) { answer = ""; }
    waiting(true);
    try {
      activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE).putExtras(tab));
      return true;
    } catch (ActivityNotFoundException | SecurityException error) {
      waiting(false);
      return false;
    }
  }

  /** True when it was for us. Any app can send such an address: without a waiting sign-in it is dropped. */
  boolean came(Intent intent) {
    Uri address = intent.getData();
    if (address == null || !"app.notebook".equals(address.getScheme())) return false;
    if (Intent.ACTION_VIEW.equals(intent.getAction()) && kept.getBoolean(WAITING, false)) tell(address.toString());
    return true;
  }

  /** The app is in front again. An address would have come before this: so the user went back without one. */
  void resumed() { if (kept.getBoolean(WAITING, false)) tell(""); }

  private void tell(String address) {
    waiting(false);
    synchronized (this) { answer = address; }
    activity.run("dispatchEvent(new Event('phonesignin'))");
  }

  /** Once. The page asks when it is told to, and when it starts: the address can be here before the page is. */
  synchronized String answer() {
    String address = answer;
    answer = "";
    return address;
  }
}

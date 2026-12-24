package app.notebook;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.UriPermission;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.CancellationSignal;
import android.provider.DocumentsContract.Document;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Single files of other apps (OneDrive), chosen once in Android's file window and then read and written
 * whenever the page asks, also after a restart: Android keeps the permission. Their content goes piece by
 * piece between them and files of ours, on a thread of its own, never through the page.
 * The other side is src/android/documents.ts.
 */
final class Documents {
  private static final int PICK = 3;
  private static final int BOTH = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
  private static final int MB = 1024 * 1024;

  private final MainActivity activity;
  private final ContentResolver resolver;
  /** What is being read has a name of its own here until it is whole. */
  private final File parts;
  private final Map<Integer, CancellationSignal> reads = new ConcurrentHashMap<>();
  private String arrived = "";

  Documents(MainActivity activity) {
    this.activity = activity;
    resolver = activity.getContentResolver();
    parts = new File(activity.getCacheDir(), "documents");
    parts.mkdirs();
    // Android stopped the app in the middle of these.
    File[] old = parts.listFiles();
    if (old != null) for (File file : old) file.delete();
  }

  void choose() {
    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
    try { activity.startActivityForResult(intent, PICK); }
    catch (ActivityNotFoundException error) { arrive("[{\"problem\":\"This phone has no file window.\"}]"); }
  }

  /** Also when Android stopped the app, or only its page, while the file window was in front. */
  void picked(int request, int result, Intent data) {
    if (request != PICK) return;
    Set<Uri> files = new LinkedHashSet<>();
    if (result == Activity.RESULT_OK && data != null) {
      if (data.getClipData() != null) {
        for (int i = 0; i < data.getClipData().getItemCount(); i++) files.add(data.getClipData().getItemAt(i).getUri());
      } else files.add(data.getData());
    }
    new Thread(() -> {
      JSONArray chosen = new JSONArray();
      for (Uri file : files) {
        if (file == null || !"content".equals(file.getScheme())) continue;
        String name = name(file);
        JSONObject one = new JSONObject();
        try {
          try {
            // OneDrive leaves out FLAG_SUPPORTS_WRITE and can be written all the same: only this tells.
            resolver.takePersistableUriPermission(file, BOTH);
            one.put("uri", file.toString());
          } catch (SecurityException refused) {
            one.put("problem", name + ": its app does not let Notebook read and write it.");
          }
          chosen.put(one.put("name", name));
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
      }
      arrive(chosen.toString());
    }).start();
  }

  private void arrive(String chosen) {
    synchronized (this) { arrived = chosen; }
    activity.run("window.documentsChosen?.()");
  }

  /** Once. The page asks when it is told to, and when it starts: the answer can be here before the page is. */
  synchronized String chosen() {
    String answer = arrived;
    arrived = "";
    return answer;
  }

  /** Every other permission is given back. */
  void keep(String uris) throws JSONException {
    Set<String> kept = new HashSet<>();
    JSONArray list = new JSONArray(uris);
    for (int i = 0; i < list.length(); i++) kept.add(list.getString(i));
    for (UriPermission grant : resolver.getPersistedUriPermissions()) {
      if (kept.contains(grant.getUri().toString())) continue;
      try { resolver.releasePersistableUriPermission(grant.getUri(), BOTH); }
      catch (SecurityException gone) { /* It went by itself. */ }
    }
  }

  private String name(Uri uri) {
    try (Cursor c = resolver.query(uri, new String[] {Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
    } catch (RuntimeException ignored) { /* Only the name. */ }
    return "That file";
  }

  /** Size and time as its app gives them; null: the file, or the permission for it, is gone. */
  private String stamp(Uri uri) {
    boolean ours = false;
    for (UriPermission grant : resolver.getPersistedUriPermissions()) {
      ours |= grant.getUri().equals(uri) && grant.isReadPermission() && grant.isWritePermission();
    }
    if (!ours) return null;
    try (Cursor c = resolver.query(uri, new String[] {Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED}, null, null, null)) {
      return c == null || !c.moveToFirst() ? null : c.getLong(0) + ":" + c.getLong(1);
    } catch (SecurityException | IllegalArgumentException gone) { return null; }
  }

  /** `problem`: `lost`, `room`, `stopped`, or `away` (perhaps later). */
  private void reply(int id, String value, String problem) {
    activity.run("window.documentDone?.(" + id + "," + JSONObject.quote(value) + "," + JSONObject.quote(problem) + ")");
  }

  /** The page hears of it at once: an app that fetches from its cloud may take long to notice. */
  void cancel(int id) {
    CancellationSignal stop = reads.remove(id);
    if (stop == null) return;
    reply(id, "", "stopped");
    stop.cancel();
  }

  /** The page is gone, and nobody waits any more. */
  void stopAll() { for (Integer id : reads.keySet()) cancel(id); }

  void work(int id, String op, Uri uri, File local) {
    CancellationSignal stop = new CancellationSignal();
    if ("fetch".equals(op)) reads.put(id, stop);
    new Thread(() -> {
      File part = new File(parts, String.valueOf(id));
      String value = "", problem = "";
      try {
        String stamp = stamp(uri);
        if (stamp == null) problem = "lost";
        else if ("stamp".equals(op)) value = stamp;
        else if ("fetch".equals(op)) {
          try (AssetFileDescriptor file = resolver.openAssetFileDescriptor(uri, "r", stop)) {
            if (file == null) throw new IOException("No file");
            try (InputStream in = file.createInputStream(); OutputStream out = new FileOutputStream(part)) { pour(id, in, out, stop); }
          }
          if (!part.renameTo(local)) throw new IOException("No place for it");
        } else {
          try (InputStream in = new FileInputStream(local); OutputStream out = replace(uri)) { pour(id, in, out, stop); }
        }
      } catch (IOException | RuntimeException error) {
        problem = Copies.full(error) ? "room" : "away";
        try { if (stamp(uri) == null) problem = "lost"; }
        catch (RuntimeException silent) { /* Its app does not answer: perhaps later. */ }
      }
      part.delete();
      // Not after `cancel`: that has answered.
      if (!"fetch".equals(op) || reads.remove(id) != null) reply(id, value, problem);
    }).start();
  }

  /** The same file, cut to nothing first. */
  private OutputStream replace(Uri uri) throws IOException {
    OutputStream out = null;
    try { out = resolver.openOutputStream(uri, "wt"); }
    catch (IOException | RuntimeException refused) { /* Some apps only know the other word for it. */ }
    if (out == null) out = resolver.openOutputStream(uri, "rwt");
    if (out == null) throw new IOException("No file");
    return out;
  }

  private void pour(int id, InputStream in, OutputStream out, CancellationSignal stop) throws IOException {
    byte[] piece = new byte[128 * 1024];
    long done = 0, told = 0;
    for (int n; (n = in.read(piece)) != -1; ) {
      stop.throwIfCanceled();
      out.write(piece, 0, n);
      done += n;
      if (done - told < MB) continue;
      told = done;
      activity.run("window.documentProgress?.(" + id + "," + done + ")");
    }
    out.flush();
  }
}

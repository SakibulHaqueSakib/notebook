package app.notebook;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract.Document;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.LinkedHashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Android keeps the grants. Only the three chosen documents can be used across restarts. */
final class Documents {
  private static final int PICK = 3;
  private static final int BOTH = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
  private final MainActivity activity;
  private final ContentResolver resolver;
  private int picker;
  private final Set<Integer> reads = java.util.concurrent.ConcurrentHashMap.newKeySet();

  void cancel(int id) { reads.remove(id); }

  Documents(MainActivity activity) {
    this.activity = activity;
    resolver = activity.getContentResolver();
  }

  void choose(int id) {
    picker = id;
    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        .addFlags(BOTH | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
    try { activity.startActivityForResult(intent, PICK); }
    catch (ActivityNotFoundException error) { reply(id, "", "This phone has no file picker."); }
  }

  void picked(int request, int result, Intent data) {
    if (request != PICK || picker == 0) return;
    int id = picker;
    picker = 0;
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
        try {
          // OneDrive can write even when FLAG_SUPPORTS_WRITE is missing.
          resolver.takePersistableUriPermission(file, BOTH);
          chosen.put(file.toString());
        } catch (RuntimeException error) {
          chosen.put("!" + name(file) + ": choose a file that allows reading and writing.");
        }
      }
      reply(id, chosen.toString(), "");
    }).start();
  }

  private String name(Uri uri) {
    try (Cursor c = resolver.query(uri, new String[] {Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
    } catch (RuntimeException ignored) { }
    return "That file";
  }

  private void reply(int id, String value, String error) {
    activity.run("window.documentDone?.(" + id + "," + JSONObject.quote(value) + "," + JSONObject.quote(error) + ")");
  }

  void work(int id, String op, Uri uri, File local) {
    if ("fetch".equals(op)) reads.add(id);
    new Thread(() -> {
      try {
        if ("release".equals(op)) {
          resolver.releasePersistableUriPermission(uri, BOTH);
          reply(id, "", "");
          return;
        }
        for (UriPermission grant : resolver.getPersistedUriPermissions()) {
          if (!grant.getUri().equals(uri) || !grant.isReadPermission() || !grant.isWritePermission()) continue;
          if ("stamp".equals(op)) {
            try (Cursor c = resolver.query(uri, new String[] {Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED}, null, null, null)) {
              if (c == null || !c.moveToFirst()) break;
              reply(id, c.getLong(0) + ":" + c.getLong(1), "");
              return;
            }
          }
          if ("fetch".equals(op)) {
            try (InputStream in = resolver.openInputStream(uri)) {
              if (in == null) throw new IOException();
              try (OutputStream out = new FileOutputStream(local)) { copy(id, in, out, true); }
            }
          } else if ("store".equals(op)) {
            try (InputStream in = new FileInputStream(local); OutputStream out = truncate(uri)) {
              copy(id, in, out, false);
            }
          } else break;
          reply(id, "", "");
          return;
        }
      } catch (IOException | RuntimeException error) {
        if ("fetch".equals(op)) local.delete();
      } finally { reads.remove(id); }
      reply(id, "", name(uri) + ": check the file and choose it again.");
    }).start();
  }

  private OutputStream truncate(Uri uri) throws IOException {
    OutputStream out;
    try { out = resolver.openOutputStream(uri, "wt"); }
    catch (IOException | RuntimeException refused) { out = null; }
    if (out == null) out = resolver.openOutputStream(uri, "rwt");
    if (out == null) throw new IOException();
    return out;
  }

  private void copy(int id, InputStream in, OutputStream out, boolean reading) throws IOException {
    byte[] bytes = new byte[128 * 1024];
    long done = 0, next = 1024 * 1024;
    for (int n; (n = in.read(bytes)) != -1;) {
      if (reading && !reads.contains(id)) throw new IOException();
      out.write(bytes, 0, n);
      done += n;
      if (done >= next) {
        activity.run("window.documentProgress?.(" + id + "," + done + ")");
        next = done + 1024 * 1024;
      }
    }
  }
}

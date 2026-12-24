package app.notebook;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.OsConstants;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import org.json.JSONObject;

/**
 * A copy of the desk (.zip) from and to other apps, through Android's own file picker and share sheet:
 * so the app needs no permission. The page only sees files in `/state/copy`; the way there and back
 * is copied here, piece by piece. Answers are `=` and a path, `!` and words for the user, or nothing
 * when the user went back.
 */
final class Copies {
  static final int OPEN = 1, SAVE = 2;
  private static final String FOLDER = "/state/copy/";
  private static final String[] ZIP = {"application/zip", "application/x-zip-compressed", "application/x-zip", "application/octet-stream"};

  private final MainActivity activity;
  private final File folder;
  /** Where the user wants the copy that is being made. */
  private Uri target;
  private boolean saving;
  private String arrived = "";
  private int count;

  Copies(MainActivity activity, File root) {
    this.activity = activity;
    folder = new File(root, FOLDER);
    folder.mkdirs();
    clear();
  }

  private void clear() {
    File[] old = folder.listFiles();
    if (old != null) for (File file : old) file.delete();
  }

  void pick(boolean save) {
    clear();
    saving = save;
    Intent intent = new Intent(save ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
    if (save) intent.setType(ZIP[0]).putExtra(Intent.EXTRA_TITLE, "Notebook.zip");
    else intent.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, ZIP);
    try { activity.startActivityForResult(intent, save ? SAVE : OPEN); }
    catch (ActivityNotFoundException error) {
      if (save) tell("out", "!This phone has no file picker.");
      else arrive("!This phone has no file picker.");
    }
  }

  void picked(int request, int result, Intent data) {
    Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
    if (request == OPEN) {
      if (uri == null) arrive("");
      else receive(uri);
    } else if (request == SAVE) {
      target = uri;
      // The app was stopped while the picker was open: nobody waits for this file any more.
      if (uri != null && !saving) new Thread(() -> drop(uri, true)).start();
      else tell("out", uri == null ? "" : "=" + FOLDER + "out.zip");
      saving = false;
    }
  }

  /** From the picker, or shared by another app. */
  void receive(Uri uri) {
    // Only what another app offers: a path could name this app's own files.
    if (!"content".equals(uri.getScheme())) return;
    String name = "in" + ++count + ".zip";
    new Thread(() -> {
      File part = new File(folder, name + "~");
      try (InputStream from = activity.getContentResolver().openInputStream(uri); OutputStream to = new FileOutputStream(part)) {
        pour(from, to);
      } catch (IOException | RuntimeException error) {
        part.delete();
        arrive("!" + words(error, "That file could not be read."));
        return;
      }
      arrive(part.renameTo(new File(folder, name)) ? "=" + FOLDER + name : "!That file could not be read.");
    }).start();
  }

  /** The page asks when it is told to, and when it starts: a file can be here before the page is. */
  synchronized String came() {
    String answer = arrived;
    arrived = "";
    return answer;
  }

  private void arrive(String answer) {
    synchronized (this) { arrived = answer; }
    tell("in", "");
  }

  /** `whole`: the page has made the copy. Otherwise it could not, and the empty new file goes again. */
  void send(boolean whole) {
    Uri uri = target;
    target = null;
    if (uri == null) {
      tell("sent", "!The copy could not be saved there.");
      return;
    }
    new Thread(() -> {
      File made = new File(folder, "out.zip");
      String answer = "=";
      if (!whole) drop(uri, true);
      else try (InputStream from = new FileInputStream(made); OutputStream to = activity.getContentResolver().openOutputStream(uri, "wt")) {
        pour(from, to);
      } catch (IOException | RuntimeException error) {
        // Half a copy is worse than none.
        drop(uri, false);
        answer = "!" + words(error, "The copy could not be saved there.");
      }
      made.delete();
      tell("sent", answer);
    }).start();
  }

  private static void pour(InputStream from, OutputStream to) throws IOException {
    if (from == null || to == null) throw new IOException("No file");
    byte[] piece = new byte[1 << 16];
    for (int n; (n = from.read(piece)) > 0; ) to.write(piece, 0, n);
    to.flush();
  }

  private static String words(Exception error, String otherwise) {
    return full(error) ? "There is not enough room for it." : otherwise;
  }

  static boolean full(Throwable error) {
    for (Throwable cause = error; cause != null; cause = cause.getCause()) {
      if (cause instanceof ErrnoException && ((ErrnoException) cause).errno == OsConstants.ENOSPC) return true;
    }
    return false;
  }

  private void drop(Uri uri, boolean onlyEmpty) {
    try {
      if (onlyEmpty) {
        try (Cursor row = activity.getContentResolver().query(uri, new String[] {OpenableColumns.SIZE}, null, null, null)) {
          if (row == null || !row.moveToFirst() || row.isNull(0) || row.getLong(0) > 0) return;
        }
      }
      DocumentsContract.deleteDocument(activity.getContentResolver(), uri);
    } catch (IOException | RuntimeException error) { /* It stays, empty. */ }
  }

  private void tell(String what, String answer) {
    activity.run("window.phoneDone?.(" + JSONObject.quote(what) + "," + JSONObject.quote(answer) + ")");
  }
}

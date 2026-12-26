package app.notebook;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import android.webkit.JavascriptInterface;
import java.io.File;
import java.io.FileDescriptor;
import java.io.InterruptedIOException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import org.json.JSONException;

/**
 * What the page may ask of the phone: files in the app's own folder, opening a link, and the storage services (Net).
 * The other side is src/android/native.ts. Every call answers with a string: `=` and the result,
 * or `!` and the name of the system error (`ENOENT`), as Node names them. File content travels as
 * one character per byte. Calls come one at a time, on a thread of the WebView.
 */
final class Bridge {
  private interface Work { String run() throws ErrnoException, InterruptedIOException; }

  private final MainActivity activity;
  /** What the page calls `/`. Nothing outside it can be named. */
  private final File root;

  Bridge(MainActivity activity) {
    this.activity = activity;
    root = activity.files();
  }

  private String file(String path) throws ErrnoException {
    if (!path.startsWith("/") || path.indexOf('\0') >= 0 || (path + "/").contains("/../")) {
      throw new ErrnoException("path", OsConstants.EACCES);
    }
    return root.getPath() + path;
  }

  private static String answer(Work work) {
    try { return "=" + work.run(); }
    catch (ErrnoException error) { return "!" + OsConstants.errnoName(error.errno); }
    catch (InterruptedIOException error) { return "!EINTR"; }
  }

  private static void flush(String path) throws ErrnoException {
    FileDescriptor fd = Os.open(path, OsConstants.O_RDONLY, 0);
    try { Os.fsync(fd); }
    finally { Os.close(fd); }
  }

  private static double ms(android.system.StructTimespec time) {
    return time.tv_sec * 1000d + time.tv_nsec / 1e6;
  }

  /** `f`, `d`, `l` or `o` (other), then size, changed, written (both ms), device and file number. */
  @JavascriptInterface
  public String stat(String path) {
    return answer(() -> {
      StructStat s = Os.lstat(file(path));
      String kind = OsConstants.S_ISREG(s.st_mode) ? "f" : OsConstants.S_ISDIR(s.st_mode) ? "d"
          : OsConstants.S_ISLNK(s.st_mode) ? "l" : "o";
      return kind + " " + s.st_size + " " + ms(s.st_ctim) + " " + ms(s.st_mtim) + " " + s.st_dev + " " + s.st_ino;
    });
  }

  /** The names in a folder, each after its kind and before a `/`. */
  @JavascriptInterface
  public String list(String path) {
    return answer(() -> {
      File folder = new File(file(path));
      File[] entries = folder.listFiles();
      if (entries == null) {
        StructStat s = Os.lstat(folder.getPath());
        throw new ErrnoException("list", OsConstants.S_ISDIR(s.st_mode) ? OsConstants.EIO : OsConstants.ENOTDIR);
      }
      StringBuilder out = new StringBuilder();
      for (File entry : entries) out.append(entry.isDirectory() ? 'd' : 'f').append(entry.getName()).append('/');
      return out.toString();
    });
  }

  /** A piece of a file: less than `length` at its end. */
  @JavascriptInterface
  public String read(String path, double from, int length) {
    return answer(() -> {
      FileDescriptor fd = Os.open(file(path), OsConstants.O_RDONLY | OsConstants.O_NOFOLLOW, 0);
      try {
        StructStat s = Os.fstat(fd);
        if (!OsConstants.S_ISREG(s.st_mode)) throw new ErrnoException("read", OsConstants.EISDIR);
        byte[] bytes = new byte[(int) Math.max(0, Math.min(length, s.st_size - (long) from))];
        int done = 0;
        while (done < bytes.length) {
          int n = Os.pread(fd, bytes, done, bytes.length - done, (long) from + done);
          if (n <= 0) break;
          done += n;
        }
        return new String(bytes, 0, done, StandardCharsets.ISO_8859_1);
      } finally { Os.close(fd); }
    });
  }

  /** SHA-256 of a whole file, in hex. JavaScript would take many times as long, at every sync, for every picture. */
  @JavascriptInterface
  public String hash(String path) {
    return answer(() -> {
      FileDescriptor fd = Os.open(file(path), OsConstants.O_RDONLY | OsConstants.O_NOFOLLOW, 0);
      try {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] piece = new byte[256 * 1024];
        for (int n; (n = Os.read(fd, piece, 0, piece.length)) > 0; ) digest.update(piece, 0, n);
        StringBuilder hex = new StringBuilder();
        for (byte one : digest.digest()) hex.append(Character.forDigit(one >> 4 & 15, 16)).append(Character.forDigit(one & 15, 16));
        return hex.toString();
      } catch (NoSuchAlgorithmException impossible) {
        throw new IllegalStateException(impossible);
      } finally { Os.close(fd); }
    });
  }

  /** `how`: `x` a new file (it must not exist), `w` replace, `a` add at the end. */
  @JavascriptInterface
  public String write(String path, String content, String how) {
    return answer(() -> {
      int flags = OsConstants.O_WRONLY | OsConstants.O_CREAT | OsConstants.O_NOFOLLOW
          | (how.equals("x") ? OsConstants.O_EXCL : how.equals("a") ? OsConstants.O_APPEND : OsConstants.O_TRUNC);
      FileDescriptor fd = Os.open(file(path), flags, 0600);
      try {
        byte[] bytes = content.getBytes(StandardCharsets.ISO_8859_1);
        int done = 0;
        while (done < bytes.length) done += Os.write(fd, bytes, done, bytes.length - done);
      } finally { Os.close(fd); }
      return "";
    });
  }

  /**
   * Replaces a small file at every key press: whole at any moment the app is stopped, but not
   * flushed, so a power cut can take the last seconds.
   */
  @JavascriptInterface
  public String keep(String path, String content) {
    String next = path + "~";
    String written = write(next, content, "w");
    if (!written.startsWith("=")) return written;
    return answer(() -> { Os.rename(file(next), file(path)); return ""; });
  }

  /** Resolves when the content is on the disk, not only with the system. */
  @JavascriptInterface
  public String sync(String path) {
    return answer(() -> { flush(file(path)); return ""; });
  }

  /** The new name is on the disk too when this returns: a phone can lose power at any moment. */
  @JavascriptInterface
  public String rename(String from, String to) {
    return answer(() -> {
      String target = file(to);
      Os.rename(file(from), target);
      flush(new File(target).getParent());
      return "";
    });
  }

  @JavascriptInterface
  public String mkdir(String path) {
    return answer(() -> { Os.mkdir(file(path), 0700); return ""; });
  }

  /** A file, or an empty folder. */
  @JavascriptInterface
  public String remove(String path) {
    return answer(() -> { Os.remove(file(path)); return ""; });
  }

  @JavascriptInterface
  public String device() { return Build.MODEL; }

  @JavascriptInterface
  public String version() {
    try { return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName; }
    catch (PackageManager.NameNotFoundException error) { return ""; }
  }

  /** False when no app opens it. The page has already checked the whole link (src/shared/links.ts). */
  @JavascriptInterface
  public boolean open(String url) {
    Uri link = Uri.parse(url);
    if (!"https".equalsIgnoreCase(link.getScheme()) && !"http".equalsIgnoreCase(link.getScheme())) return false;
    try {
      activity.startActivity(new Intent(Intent.ACTION_VIEW, link).addCategory(Intent.CATEGORY_BROWSABLE));
      return true;
    } catch (ActivityNotFoundException | SecurityException error) { return false; }
  }

  /** The title to the clipboard, and the Zotero app in front: it takes no links. False: it is not here. */
  @JavascriptInterface
  public boolean zotero(String title) {
    Intent launch = activity.getPackageManager().getLaunchIntentForPackage("org.zotero.android");
    if (launch == null) return false;
    try {
      android.content.ClipboardManager clipboard = activity.getSystemService(android.content.ClipboardManager.class);
      clipboard.setPrimaryClip(android.content.ClipData.newPlainText("Paper title", title));
      activity.startActivity(launch);
      return true;
    } catch (ActivityNotFoundException | SecurityException error) { return false; }
  }

  /** The whole new list of reminders, in JSON: see Reminders. */
  @JavascriptInterface
  public void remind(String list) { Reminders.set(activity, list); }

  /** The answer: `window.notificationsAnswered()`. */
  @JavascriptInterface
  public void askNotifications() { activity.runOnUiThread(activity::askNotifications); }

  @JavascriptInterface
  public boolean tryReminder() { return Reminders.tryOne(activity); }

  @JavascriptInterface
  public String openedReminder() { return activity.openedReminder(); }

  @JavascriptInterface
  public String reminderHeld() { return Reminders.held(activity); }

  /** Android's own screen for this app: its notifications, or all about it (battery). */
  @JavascriptInterface
  public void openReminderSettings(boolean notifications) {
    Intent screen = notifications
        ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName())
        : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.getPackageName(), null));
    try { activity.startActivity(screen); }
    catch (ActivityNotFoundException | SecurityException error) { /* This phone has no such screen. */ }
  }

  /** Android's file window (Documents.java). The answer: `window.documentsChosen()`, then `chosenDocuments`. */
  @JavascriptInterface
  public void chooseDocuments() { activity.runOnUiThread(activity.documents::choose); }

  /** A list of `{ uri, name }`, or `{ problem }` for one that cannot be used; nothing when none was chosen since the last time. */
  @JavascriptInterface
  public String chosenDocuments() { return activity.documents.chosen(); }

  /** A list of addresses. Android's permission for every other file is given back. */
  @JavascriptInterface
  public void keepDocuments(String uris) throws JSONException { activity.documents.keep(uris); }

  /** `stamp`, `fetch` into a file of ours, or `store` from one. The answer: `window.documentDone(id, value, problem)`. */
  @JavascriptInterface
  public void document(int id, String op, String uri, String path) throws ErrnoException {
    activity.documents.work(id, op, Uri.parse(uri), new File(file(path)));
  }

  @JavascriptInterface
  public void cancelRead(int id) { activity.documents.cancel(id); }

  /** Colours beside the page: behind the status bar, and behind the navigation bar. */
  @JavascriptInterface
  public void look(int top, int bottom, boolean dark) {
    activity.runOnUiThread(() -> activity.look(top, bottom, dark));
  }

  /** Copies of the desk: see Copies. The answers come later, to `phoneDone` in src/android/main.ts. */
  @JavascriptInterface
  public void pick(boolean save) { activity.runOnUiThread(() -> activity.copies.pick(save)); }

  @JavascriptInterface
  public String came() { return activity.copies.came(); }

  @JavascriptInterface
  public void send(boolean whole) { activity.runOnUiThread(() -> activity.copies.send(whole)); }

  /** A request to a storage service: see Net. First its body, if it has one. False: that is too large. */
  @JavascriptInterface
  public boolean netBody(String id, String piece) { return activity.net.body(id, piece); }

  @JavascriptInterface
  public void net(String id, String method, String address, String headers) { activity.net.start(id, method, address, headers); }

  @JavascriptInterface
  public void netStop(String id) { activity.net.stop(id); }

  /** See SignIn. False: the phone's browser did not open. */
  @JavascriptInterface
  public boolean signIn(String address) { return activity.signIn.open(address); }

  @JavascriptInterface
  public String signedIn() { return activity.signIn.answer(); }

  private interface Lock { byte[] turn(byte[] bytes) throws GeneralSecurityException, IOException; }

  private static String turned(String text, Lock lock) {
    try { return "=" + new String(lock.turn(text.getBytes(StandardCharsets.ISO_8859_1)), StandardCharsets.ISO_8859_1); }
    // Some phones' key stores fail with a RuntimeException of their own.
    catch (GeneralSecurityException | IOException | RuntimeException error) { return "!EKEY"; }
  }

  /** See Secrets. */
  @JavascriptInterface
  public String seal(String plain) { return turned(plain, Secrets::seal); }

  @JavascriptInterface
  public String unseal(String closed) { return turned(closed, Secrets::open); }
}

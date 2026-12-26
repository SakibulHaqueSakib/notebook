package app.notebook;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.MimeTypeMap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import org.json.JSONException;
import org.json.JSONObject;

/** The window: the app's own page, and nothing else. */
public final class MainActivity extends Activity {
  /** `.invalid` can never be a real site. The page's storage hangs on this name: do not change it. */
  private static final String HOST = "notebook.invalid";
  /** The first WebView with what the screens need (popover). It is updated through the Play Store. */
  private static final int OLDEST_WEBVIEW = 114;

  private FrameLayout frame;
  private View bottom;
  private WebView web;
  Documents documents;
  Copies copies;
  Net net;
  SignIn signIn;
  /** The reminder that was tapped, for the page: `{ date?, noteId? }`, or empty. */
  private String tapped = "";

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    documents = new Documents(this);
    copies = new Copies(this, files());
    net = new Net(this);
    signIn = new SignIn(this);
    // Not again when Android brings the window back, or when it is opened from the recent apps.
    if (state == null && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) shared(getIntent());
    frame = new FrameLayout(this);
    bottom = new View(this);
    frame.addView(bottom, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, 0, Gravity.BOTTOM));
    setContentView(frame);
    getWindow().setDecorFitsSystemWindows(false);
    // Bars, cut-outs and the keyboard take their room from the page, so it never lies under them.
    frame.setOnApplyWindowInsetsListener((view, insets) -> {
      Insets room = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
      if (web != null) {
        FrameLayout.LayoutParams page = (FrameLayout.LayoutParams) web.getLayoutParams();
        page.setMargins(room.left, room.top, room.right, room.bottom);
        web.setLayoutParams(page);
      }
      bottom.getLayoutParams().height = room.bottom;
      bottom.requestLayout();
      return WindowInsets.CONSUMED;
    });
    if (Build.VERSION.SDK_INT >= 33) {
      getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
    }
    if (webViewVersion() < OLDEST_WEBVIEW) {
      TextView words = new TextView(this);
      words.setText(R.string.old_webview);
      words.setPadding(64, 256, 64, 64);
      frame.addView(words);
      return;
    }
    openPage();
  }

  /** What the page calls `/`. Nothing outside it can be named. */
  File files() {
    File root = new File(getFilesDir(), "notebook");
    root.mkdirs();
    return root;
  }

  /** A tapped reminder, the way back from signing in, or a copy of the desk that another app shares or opens with this one. */
  @SuppressWarnings("deprecation")
  private void shared(Intent intent) {
    if (Reminders.TAPPED.equals(intent.getAction())) {
      reminderTapped(intent);
      return;
    }
    if (signIn.came(intent)) return;
    Uri file = Intent.ACTION_SEND.equals(intent.getAction()) ? intent.getParcelableExtra(Intent.EXTRA_STREAM)
        : Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : null;
    if (file != null) copies.receive(file);
  }

  private synchronized void reminderTapped(Intent intent) {
    try { tapped = new JSONObject().put("date", intent.getStringExtra("date")).put("noteId", intent.getStringExtra("noteId")).toString(); }
    catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    run("window.reminderOpened?.()");
  }

  /** Once. The page asks when it is told to, and when it starts: the tap can be here before the page is. */
  synchronized String openedReminder() {
    String where = tapped;
    tapped = "";
    return where;
  }

  /** Android shows its question only the first times; after that the answer comes at once. */
  void askNotifications() {
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 0);
    } else run("window.notificationsAnswered?.()");
  }

  @Override
  public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
    run("window.notificationsAnswered?.()");
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    shared(intent);
  }

  @Override
  protected void onResume() {
    super.onResume();
    signIn.resumed();
  }

  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    documents.picked(request, result, data);
    copies.picked(request, result, data);
  }

  void run(String script) {
    runOnUiThread(() -> { if (web != null) web.evaluateJavascript(script, null); });
  }

  private static int webViewVersion() {
    PackageInfo info = WebView.getCurrentWebViewPackage();
    try { return info == null ? 0 : Integer.parseInt(info.versionName.split("\\.")[0]); }
    catch (NumberFormatException error) { return OLDEST_WEBVIEW; }
  }

  // The page is ours, and shouldInterceptRequest lets no other in.
  @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
  private void openPage() {
    WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
    web = new WebView(this);
    web.setBackgroundColor(getColor(R.color.surface));
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(false);
    settings.setGeolocationEnabled(false);
    // Even in a sign-in build only Net can reach the network.
    settings.setBlockNetworkLoads(true);
    // Our CSS handles dark mode; keep WebView from darkening our light theme when the phone is dark.
    if (Build.VERSION.SDK_INT >= 33) settings.setAlgorithmicDarkeningAllowed(false);
    web.setWebViewClient(new WebViewClient() {
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }

      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return serve(request.getUrl());
      }

      @Override
      public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        // The page's process was stopped, mostly to free memory. Start it again.
        frame.removeView(web);
        web.destroy();
        net.stopAll();
        documents.stopAll();
        openPage();
        return true;
      }
    });
    web.addJavascriptInterface(new Bridge(this), "phone");
    frame.addView(web, 0);
    frame.requestApplyInsets();
    web.loadUrl("https://" + HOST + "/");
  }

  /** The app's own files, and what Net has got for the page; every other address is refused. */
  private WebResourceResponse serve(Uri url) {
    if ("data".equals(url.getScheme())) return null;
    String path = "/".equals(url.getPath()) ? "/index.html" : url.getPath();
    if ("https".equals(url.getScheme()) && HOST.equals(url.getAuthority()) && path != null) {
      if (path.startsWith("/net/")) {
        WebResourceResponse came = net.take(path.substring(5));
        if (came != null) return came;
      }
      String ending = path.substring(path.lastIndexOf('.') + 1);
      String type = ending.equals("js") ? "text/javascript" : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ending);
      try { return new WebResourceResponse(type, "utf-8", getAssets().open("web" + path)); }
      catch (IOException error) { /* Not one of ours. */ }
    }
    return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, new ByteArrayInputStream(new byte[0]));
  }

  void look(int top, int below, boolean dark) {
    frame.setBackgroundColor(top);
    bottom.setBackgroundColor(below);
    if (web != null) web.setBackgroundColor(top);
    int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
    WindowInsetsController bars = getWindow().getInsetsController();
    if (bars != null) bars.setSystemBarsAppearance(dark ? 0 : light, light);
    getWindow().setNavigationBarContrastEnforced(false);
    if (Build.VERSION.SDK_INT < 35) clearBarColours();
  }

  /** Android 11 to 14; 15+ draws behind the bars with transparent colours by default. */
  @SuppressWarnings("deprecation")
  private void clearBarColours() {
    getWindow().setStatusBarColor(Color.TRANSPARENT);
    getWindow().setNavigationBarColor(Color.TRANSPARENT);
  }

  /** Light or dark: rebase the window's theme first so WebView reads the new isLightTheme. */
  @Override
  public void onConfigurationChanged(Configuration now) {
    getTheme().rebase();
    super.onConfigurationChanged(now);
  }

  /** The page goes one step back, or says it has nowhere to go: then the app steps aside. */
  private void back() {
    if (web == null) finish();
    else web.evaluateJavascript("window.goBack?.()", gone -> { if (!"true".equals(gone)) moveTaskToBack(true); });
  }

  /** Android 11 and 12. */
  @Override
  @SuppressWarnings("deprecation")
  @SuppressLint("GestureBackNavigation")
  public void onBackPressed() { back(); }

  @Override
  protected void onDestroy() {
    net.stopAll();
    documents.stopAll();
    if (web != null) {
      frame.removeView(web);
      web.destroy();
      web = null;
    }
    super.onDestroy();
  }
}

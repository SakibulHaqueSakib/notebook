package app.notebook;

import android.content.Intent;
import android.webkit.WebResourceResponse;

/** The same bridge in builds without a storage account. */
final class Net {
  Net(MainActivity activity) {}
  boolean body(String id, String piece) { return false; }
  void start(String id, String method, String address, String headers) {}
  void stop(String id) {}
  void stopAll() {}
  WebResourceResponse take(String path) { return null; }
}

final class SignIn {
  SignIn(MainActivity activity) {}
  boolean open(String address) { return false; }
  String answer() { return ""; }
  void resumed() {}
  boolean came(Intent intent) { return false; }
}

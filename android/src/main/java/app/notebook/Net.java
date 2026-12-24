package app.notebook;

import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.ProtocolException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.SSLException;
import org.json.JSONObject;

/**
 * The page's `fetch` (src/android/online.ts), to the services in Hosts and to no other. The body comes
 * in pieces, then `start` sends; when status and headers are there the page is told (`phonenet`) and
 * loads `/net/<id>`, which MainActivity answers with what comes from the service: bytes, never a string.
 * No cookies and no cache: an app has none unless it sets one up. Addresses are not logged: they can hold a key.
 */
final class Net {
  /**
   * ponytail: a body waits here in memory. OneDrive is sent 5 MB at a time; a service that wants a large
   * file in one request (Google Drive) needs its body read from the file instead.
   */
  private static final int LARGEST_BODY = 64 * 1024 * 1024;

  private static final class Call {
    final List<byte[]> body = new ArrayList<>();
    int size;
    volatile HttpURLConnection line;
    volatile boolean stopped;
    WebResourceResponse answer;
  }
  private static final class Refused extends IOException {}

  private final MainActivity activity;
  private final Map<String, Call> calls = new ConcurrentHashMap<>();
  private final ExecutorService work = Executors.newCachedThreadPool();

  Net(MainActivity activity) { this.activity = activity; }

  private Call call(String id) { return calls.computeIfAbsent(id, key -> new Call()); }

  /** False: too large. */
  boolean body(String id, String piece) {
    Call call = call(id);
    call.size += piece.length();
    if (call.size > LARGEST_BODY) return false;
    call.body.add(piece.getBytes(StandardCharsets.ISO_8859_1));
    return true;
  }

  /** `headers`: `name: value`, one a line. */
  void start(String id, String method, String address, String headers) {
    Call call = call(id);
    work.execute(() -> {
      String problem = "";
      try { call.answer = send(id, call, method, address, headers); }
      catch (IOException | RuntimeException error) {
        calls.remove(id);
        problem = name(error);
      }
      activity.run("dispatchEvent(new CustomEvent('phonenet',{detail:[" + JSONObject.quote(id) + "," + JSONObject.quote(problem) + "]}))");
    });
  }

  private WebResourceResponse send(String id, Call call, String method, String address, String headers) throws IOException {
    URL url = new URL(address);
    boolean away = false;
    for (int hop = 0; hop < 10; hop++) {
      if (!Hosts.allows(url.toString(), BuildConfig.TEST_HOST)) throw new Refused();
      HttpURLConnection line = (HttpURLConnection) url.openConnection();
      call.line = line;
      if (call.stopped) throw new InterruptedIOException();
      line.setInstanceFollowRedirects(false);
      line.setConnectTimeout(30_000);
      line.setReadTimeout(120_000);
      line.setRequestMethod(method);
      boolean sends = call.size > 0 || method.equals("POST") || method.equals("PUT") || method.equals("PATCH");
      for (String header : headers.split("\n")) {
        int colon = header.indexOf(": ");
        if (colon < 0) continue;
        String name = header.substring(0, colon).toLowerCase(Locale.ROOT);
        // The key to the user's files is for the host it was given to.
        if (away && name.equals("authorization") || !sends && name.startsWith("content-")) continue;
        line.setRequestProperty(name, header.substring(colon + 2));
      }
      // Android's own would name the phone's model.
      line.setRequestProperty("User-Agent", "Notebook");
      if (sends) {
        line.setDoOutput(true);
        line.setFixedLengthStreamingMode(call.size);
        try (OutputStream out = line.getOutputStream()) { for (byte[] piece : call.body) out.write(piece); }
      }
      int status = line.getResponseCode();
      String next = line.getHeaderField("Location");
      if (status >= 300 && status < 400 && next != null) {
        // Closed, not cut: the next request can use the same connection.
        line.getInputStream().close();
        URL to = new URL(url, next);
        away |= !to.getProtocol().equals(url.getProtocol()) || !to.getAuthority().equalsIgnoreCase(url.getAuthority());
        if (status == 303 && !method.equals("HEAD") || status < 303 && method.equals("POST")) {
          method = "GET";
          call.body.clear();
          call.size = 0;
        }
        url = to;
        continue;
      }
      if (status < 200 || status >= 300 && status < 400) throw new ProtocolException();
      return answer(id, line, status);
    }
    throw new ProtocolException();
  }

  private WebResourceResponse answer(String id, HttpURLConnection line, int status) throws IOException {
    Map<String, String> headers = new HashMap<>();
    for (Map.Entry<String, List<String>> header : line.getHeaderFields().entrySet()) {
      String name = header.getKey() == null ? "" : header.getKey().toLowerCase(Locale.ROOT);
      // The page's window would keep a cookie. The others are about the way here, not the content.
      if (name.isEmpty() || name.startsWith("set-cookie") || name.equals("transfer-encoding") || name.startsWith("x-android-")) continue;
      headers.put(name, String.join(", ", header.getValue()));
    }
    InputStream from = status >= 400 ? line.getErrorStream() : line.getInputStream();
    String reason = line.getResponseMessage();
    InputStream body = new FilterInputStream(from == null ? new ByteArrayInputStream(new byte[0]) : from) {
      @Override
      public void close() throws IOException {
        calls.remove(id);
        super.close();
      }
    };
    return new WebResourceResponse(null, null, status, reason == null || reason.isEmpty() ? "-" : reason, headers, body);
  }

  /** What came for `/net/<id>`, once. */
  WebResourceResponse take(String id) {
    Call call = calls.get(id);
    if (call == null) return null;
    WebResourceResponse answer = call.answer;
    call.answer = null;
    return answer;
  }

  /** The page does not want it any more. Not on the window's thread: closing a line can wait for the network. */
  void stop(String id) {
    Call call = calls.remove(id);
    if (call == null) return;
    call.stopped = true;
    HttpURLConnection line = call.line;
    if (line != null) work.execute(line::disconnect);
  }

  /** The page that asked is gone. */
  void stopAll() { for (String id : calls.keySet()) stop(id); }

  /** The names Node has for these. */
  private static String name(Exception error) {
    return error instanceof Refused ? "EACCES" : error instanceof UnknownHostException ? "ENOTFOUND"
        : error instanceof SocketTimeoutException ? "ETIMEDOUT" : error instanceof ConnectException ? "ECONNREFUSED"
        : error instanceof SSLException ? "EPROTO" : "ECONNRESET";
  }
}

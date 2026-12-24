package app.notebook;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Where the app may send anything. Plain Java, so that tests/android/HostsCheck.java can ask it on a computer. */
final class Hosts {
  /** A name that starts with a dot stands for everything under it. A new storage service: add its names here. */
  private static final String[] ALLOWED = {
    // Microsoft: files, sign-in, and where both kinds of account are sent for the content of a file.
    "graph.microsoft.com", "login.microsoftonline.com", ".sharepoint.com", ".1drv.com", "my.microsoftpersonalcontent.com",
  };
  /** So strict that every reader of the address finds the same host in it: no user, no other port, no `\`. */
  private static final Pattern ADDRESS = Pattern.compile("(https?)://([a-z0-9.-]+)(:\\d+)?(?:[/?#].*)?", Pattern.CASE_INSENSITIVE);

  private Hosts() {}

  /** `testHost`: the computer of the emulator, by http and at any port. Empty in every app but the debug one (build.gradle). */
  static boolean allows(String address, String testHost) {
    Matcher parts = ADDRESS.matcher(address);
    if (!parts.matches()) return false;
    String host = parts.group(2).toLowerCase(Locale.ROOT);
    if (!testHost.isEmpty() && host.equals(testHost)) return true;
    if (!"https".equalsIgnoreCase(parts.group(1)) || (parts.group(3) != null && !":443".equals(parts.group(3)))) return false;
    for (String name : ALLOWED) if (name.startsWith(".") ? host.endsWith(name) : host.equals(name)) return true;
    return false;
  }
}

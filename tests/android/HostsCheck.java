package app.notebook;

/** Run by online.spec.ts on this computer: which addresses the app may use, as a release has it and as the debug app. */
final class HostsCheck {
  public static void main(String[] args) {
    String[] yes = {
      "https://graph.microsoft.com/v1.0/me/drive/root:/a%20b", "https://GRAPH.microsoft.com:443/", "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      "https://university-my.sharepoint.com/personal/x/_layouts/15/download.aspx?tempauth=1", "https://sn3302.up.1drv.com/up/1", "https://a-b.files.1drv.com/y",
      "https://my.microsoftpersonalcontent.com/personal/x", "https://graph.microsoft.com",
    };
    String[] no = {
      "http://graph.microsoft.com/", "http://10.0.2.2:8080/", "https://10.0.2.2/", "https://example.com/", "https://graph.microsoft.com.example.com/",
      "https://evilsharepoint.com/", "https://sharepoint.com/", "https://graph.microsoft.com@example.com/", "https://example.com\\@graph.microsoft.com/",
      "https://graph.microsoft.com\\@example.com/", "https://user:x@graph.microsoft.com/", "https://graph.microsoft.com:8443/", "https://graph.microsoft.com./",
      "https://example.com/#https://graph.microsoft.com/", "https://example.com?.sharepoint.com", "file:///data/x", "content://x/y", "https:graph.microsoft.com", "",
      "https://localhost/", "https://notebook.invalid/", "https://graph.microsoft.com\n.example.com/",
    };
    for (String address : yes) if (!Hosts.allows(address, "")) throw new AssertionError("refused: " + address);
    for (String address : no) if (Hosts.allows(address, "")) throw new AssertionError("allowed: " + address);
    if (!Hosts.allows("http://10.0.2.2:8080/x", "10.0.2.2")) throw new AssertionError("the debug app needs the test server");
    if (Hosts.allows("http://10.0.2.20/", "10.0.2.2") || Hosts.allows("http://graph.microsoft.com/", "10.0.2.2")) throw new AssertionError("the debug app allows too much");
  }
}

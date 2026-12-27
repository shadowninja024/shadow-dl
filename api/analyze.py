"""Fast server-side analyze: native yt-dlp on Vercel (seconds, not WASM).
Cookies come from the YT_COOKIES env secret (never in code/GitHub).
Returns trimmed info incl. direct format URLs for instant downloads.
Browser engine remains the fallback in the frontend."""
import json, os, shutil, tempfile
from http.server import BaseHTTPRequestHandler

FMT_KEYS = ("format_id","ext","height","width","fps","vcodec","acodec","tbr","abr","vbr","filesize","filesize_approx","format_note","url","protocol")


def ensure_deno():
    """Vercel Python has no JS runtime; yt-dlp-ejs needs deno/node to
    unlock YouTube formats. Fetch deno once into /tmp (warm reuse)."""
    import stat, urllib.request, zipfile, io
    path = "/tmp/deno"
    if os.path.exists(path):
        return path
    url = "https://dl.deno.land/release/v2.9.10/deno-x86_64-unknown-linux-gnu.zip"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    data = urllib.request.urlopen(req, timeout=50).read()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        z.extract("deno", "/tmp")
    os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
    return path

def analyze(url):
    import yt_dlp
    opts = {"quiet": True, "no_warnings": True, "skip_download": True,
            "noplaylist": True, "playlistend": 50, "socket_timeout": 15,
            "retries": 1, "extractor_retries": 1, "ignore_no_formats_error": True,
            "extractor_args": {"youtube": {"player_client": ["web", "android_vr"]}}, "js_runtimes": {"deno": {"path": ensure_deno()}}}
    cookies = os.environ.get("YT_COOKIES", "").strip()
    if cookies:
        fd, path = tempfile.mkstemp(suffix=".txt")
        with os.fdopen(fd, "w") as f: f.write(cookies)
        opts["cookiefile"] = path
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    out = {k: info.get(k) for k in ("id","title","uploader","channel","duration","thumbnail","extractor","extractor_key","webpage_url","_type")}
    out["formats"] = [{k: f.get(k) for k in FMT_KEYS} for f in (info.get("formats") or []) if f.get("url")]
    if info.get("entries"):
        out["entries"] = [{"id": e.get("id"), "title": e.get("title"), "url": e.get("url") or e.get("webpage_url")} for e in info["entries"] if e]
    out["_node"]=shutil.which("node"); out["_deno"]=shutil.which("deno"); return out

class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        origin = self.headers.get("Origin", "")
        if origin and "shadow-dl" not in origin and "localhost" not in origin:
            return self._send(403, {"error": "Origin not allowed"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            url = str(body.get("url", ""))
            if not url.startswith(("http://", "https://")):
                return self._send(400, {"error": "Valid http(s) link required"})
            self._send(200, analyze(url))
        except Exception as e:
            self._send(502, {"error": str(e)[:400], "cookies_env_present": bool(os.environ.get("YT_COOKIES")), "cookies_env_len": len(os.environ.get("YT_COOKIES","")), "node": shutil.which("node"), "deno": shutil.which("deno")})
    def _send(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

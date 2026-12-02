from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class LifePatternHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
    }

    def log_message(self, format, *args):
        print(f"{self.address_string()} - {format % args}", flush=True)


if __name__ == "__main__":
    host = "127.0.0.1"
    port = 8765
    server = ThreadingHTTPServer((host, port), LifePatternHandler)
    print(f"Life Pattern Dashboard: http://{host}:{port}")
    server.serve_forever()

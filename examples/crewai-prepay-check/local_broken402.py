"""A tiny local server that answers a deliberately broken 402.

Run it, then point the example at it:

    python local_broken402.py
    python main.py http://127.0.0.1:8402/paid

The PAYMENT-REQUIRED header is not decodable, so the pre-pay check
reports fixes > 0 and the agent says it will not pay.
"""

from http.server import BaseHTTPRequestHandler, HTTPServer


class Broken402(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("PAYMENT-REQUIRED", "not-a-valid-payload")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"error": "payment required"}')

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    print("Serving a broken 402 on http://127.0.0.1:8402/paid (Ctrl+C to stop)")
    HTTPServer(("127.0.0.1", 8402), Broken402).serve_forever()

import os
import hmac
import json
import urllib.request
import urllib.error
from pathlib import Path
from threading import BoundedSemaphore

audio_slots = BoundedSemaphore(2)
from http.server import HTTPServer, ThreadingHTTPServer, BaseHTTPRequestHandler
from dotenv import load_dotenv

env_path = Path(__file__).resolve().parent.parent / ".env"
if env_path.exists():
    load_dotenv(env_path)
else:
    load_dotenv()

from interview_ai import process_audio_payload

class GeminiCopilotHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path not in ("/chat", "/process-audio"):
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b'{"error": "Not found"}')
            return

        # When exposed through a public proxy, require the backend's shared secret.
        shared_secret = os.getenv("AI_SHARED_SECRET", "")
        if shared_secret and not hmac.compare_digest(
                self.headers.get("X-AI-Key", "").encode("utf-8"), shared_secret.encode("utf-8")):
            self.send_response(403)
            self.end_headers()
            self.wfile.write(b'{"error": "Forbidden"}')
            return

        self.connection.settimeout(30)
        try:
            content_length = int(self.headers.get('Content-Length', 0))
        except ValueError:
            self.send_error(400); return
        limit = 26 * 1024 * 1024 if self.path == "/process-audio" else 1024 * 1024
        if content_length <= 0 or content_length > limit:
            self.send_error(413); return
        body_bytes = self.rfile.read(content_length)
        
        try:
            req_data = json.loads(body_bytes.decode('utf-8'))
        except Exception:
            self.send_response(400)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"error": "Invalid JSON"}')
            return

        if self.path == "/process-audio":
            if not audio_slots.acquire(blocking=False):
                self.send_error(503); return
            try:
                status_code, resp_dict = process_audio_payload(req_data)
            finally:
                audio_slots.release()
            out_bytes = json.dumps(resp_dict).encode('utf-8')
            self.send_response(status_code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(out_bytes)))
            self.end_headers()
            self.wfile.write(out_bytes)
            return

        message = req_data.get('message', '')
        history = req_data.get('history', [])
        context = req_data.get('context', {})

        load_dotenv(override=True)
        env_path = Path(__file__).resolve().parent.parent / ".env"
        if env_path.exists():
            load_dotenv(env_path, override=True)

        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            print("[DEBUG] GEMINI_API_KEY environment variable is missing or empty!")
            out_bytes = b'{"error": "GEMINI_API_KEY is not configured."}'
            self.send_response(500)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(out_bytes)))
            self.end_headers()
            self.wfile.write(out_bytes)
            return

        model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"

        ctx_info = []
        if context.get("role"):
            ctx_info.append(f"Interview Role/Title: {context.get('role')}")
        if context.get("job_description"):
            ctx_info.append(f"Job Description: {context.get('job_description')}")
        if context.get("candidate_profile"):
            ctx_info.append(f"Candidate Name/Profile: {context.get('candidate_profile')}")
        if context.get("topics"):
            ctx_info.append(f"Topics: {', '.join(context.get('topics'))}")

        system_instruction = (
            "You are an AI Interview Copilot for InterviewShield assisting a human interviewer during a live interview.\n"
            "Be concise, direct, helpful, and professional. Answer questions, suggest follow-ups, or clarify technical concepts.\n"
            + ("\nINTERVIEW CONTEXT:\n" + "\n".join(ctx_info) if ctx_info else "")
        )

        contents = [
            {"role": "user", "parts": [{"text": system_instruction}]},
            {"role": "model", "parts": [{"text": "Understood. I am ready to assist as your interview copilot."}]}
        ]

        for item in history[-10:]:
            role = "user" if item.get("role") in ("user", "interviewer") else "model"
            text = item.get("content", "").strip()
            if text:
                contents.append({"role": role, "parts": [{"text": text}]})

        contents.append({"role": "user", "parts": [{"text": message}]})

        payload = json.dumps({"contents": contents}).encode("utf-8")
        headers = {"Content-Type": "application/json"}

        try:
            req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=30) as resp:
                res_data = json.loads(resp.read().decode("utf-8"))
                candidates = res_data.get("candidates", [])
                reply_text = "No response text received from Gemini."
                if candidates and "content" in candidates[0]:
                    parts = candidates[0]["content"].get("parts", [])
                    if parts and "text" in parts[0]:
                        reply_text = parts[0]["text"].strip()

                out_bytes = json.dumps({"reply": reply_text}).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)

        except urllib.error.HTTPError as err:
            print("Gemini HTTP Error:", err.code)
            out_bytes = json.dumps({"error": "AI copilot unavailable"}).encode('utf-8')
            self.send_response(502)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(out_bytes)))
            self.end_headers()
            self.wfile.write(out_bytes)
        except Exception as exc:
            out_bytes = json.dumps({"error": "AI copilot unavailable"}).encode('utf-8')
            self.send_response(502)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(out_bytes)))
            self.end_headers()
            self.wfile.write(out_bytes)

def run():
    host = os.getenv("AI_HOST", "127.0.0.1")
    port = int(os.getenv("AI_PORT", "8000"))
    server_address = (host, port)
    httpd = ThreadingHTTPServer(server_address, GeminiCopilotHandler)
    print(f"Gemini Copilot service running on http://{host}:{port} (threaded)")
    httpd.serve_forever()

if __name__ == "__main__":
    run()

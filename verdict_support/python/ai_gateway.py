#!/usr/bin/env python3
"""Ethical AI request gateway for Verdict Support.

Every AI request passes through here before it leaves the server. The gateway:

1. READS the request minimally: direct identifiers and credentials (emails,
   phone numbers, long numeric ids, API-key-shaped strings, private-key
   blocks, tokenised URLs) are redacted before the model ever sees them.
2. REFUSES requests that are too large to review responsibly.
3. AUDITS each decision into an append-only log encrypted with a key that is
   separate from every other Verdict key (motion vault, sessions, browser
   storage). The audit stores the already-redacted text plus non-identifying
   metadata, and keeps only the most recent records.

Modes:
    python ai_gateway.py                 # JSON request on stdin -> JSON on stdout
    python ai_gateway.py --decrypt-audit # print the decrypted audit log
    python ai_gateway.py --audit-path PATH --decrypt-audit

Environment (all optional):
    VERDICT_AI_AUDIT_DIR          audit directory (default .local-data/ai-audit)
    VERDICT_AI_AUDIT_KEY          32-byte key, 64 hex chars or base64
    VERDICT_AI_AUDIT_MAX_RECORDS  retention cap (default 500)

Encryption note: this uses only the Python standard library, so records are
sealed with encrypt-then-MAC built from HMAC-SHA256 (a PRF-based stream plus a
MAC with domain-separated subkeys). That construction is sound but it is not a
substitute for a vetted AEAD library in a high-assurance deployment.
"""

import base64
import hashlib
import hmac
import json
import os
import re
import sys
import time

MAX_REQUEST_CHARS = 60_000
MAX_FIELD_CHARS = 40_000
DEFAULT_AUDIT_DIR = os.path.join(".local-data", "ai-audit")
KEY_FILE = "ai-audit.key"
LOG_FILE = "audit.log"
ENCRYPTION_LABEL = b"verdict-ai-audit"

SECRET_PATTERNS = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"), "[private-key]"),
    (re.compile(r"\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b"), "[secret]"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"), "[secret]"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"), "[secret]"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{12,}", re.IGNORECASE), "Bearer [secret]"),
    (re.compile(r"(https?://[^\s?#]*)\?[^\s#]*(?:token|key|secret|sig|password)=[^\s&#]+[^\s]*", re.IGNORECASE), r"\1?[redacted-params]"),
]
IDENTIFIER_PATTERNS = [
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[email]"),
    (re.compile(r"(?<![\w-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,4}[\s.-]\d{3,4}[\s.-]\d{3,4}(?![\w-])"), "[phone]"),
    (re.compile(r"\b\d{13,}\b"), "[identifier]"),
]


def redact(value):
    """Return (clean_text, redaction_count). Secrets are removed first."""
    text = value if isinstance(value, str) else ""
    count = 0
    for pattern, replacement in SECRET_PATTERNS + IDENTIFIER_PATTERNS:
        text, found = pattern.subn(replacement, text)
        count += found
    return text[:MAX_FIELD_CHARS], count


def derive(master, label):
    return hmac.new(master, ENCRYPTION_LABEL + b":" + label, hashlib.sha256).digest()


def keystream(enc_key, nonce, length):
    blocks = []
    counter = 0
    while sum(len(block) for block in blocks) < length:
        blocks.append(hmac.new(enc_key, b"stream" + nonce + counter.to_bytes(8, "big"), hashlib.sha256).digest())
        counter += 1
    return b"".join(blocks)[:length]


def seal(master, plaintext):
    enc_key = derive(master, b"enc:v1")
    mac_key = derive(master, b"mac:v1")
    nonce = os.urandom(16)
    data = plaintext.encode("utf-8")
    ciphertext = bytes(a ^ b for a, b in zip(data, keystream(enc_key, nonce, len(data))))
    tag = hmac.new(mac_key, b"v1" + nonce + ciphertext, hashlib.sha256).digest()
    return base64.b64encode(nonce + ciphertext + tag).decode("ascii")


def open_record(master, encoded):
    enc_key = derive(master, b"enc:v1")
    mac_key = derive(master, b"mac:v1")
    blob = base64.b64decode(encoded, validate=True)
    if len(blob) < 16 + 32:
        raise ValueError("record is too short")
    nonce, ciphertext, tag = blob[:16], blob[16:-32], blob[-32:]
    expected = hmac.new(mac_key, b"v1" + nonce + ciphertext, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        raise ValueError("authentication failed")
    return bytes(a ^ b for a, b in zip(ciphertext, keystream(enc_key, nonce, len(ciphertext)))).decode("utf-8")


def load_key(audit_dir):
    configured = os.environ.get("VERDICT_AI_AUDIT_KEY", "").strip()
    if configured:
        key = bytes.fromhex(configured) if re.fullmatch(r"[0-9a-fA-F]{64}", configured) else base64.b64decode(configured, validate=True)
        if len(key) != 32:
            raise ValueError("VERDICT_AI_AUDIT_KEY must be 32 bytes (64 hex chars or base64)")
        return key
    os.makedirs(audit_dir, mode=0o700, exist_ok=True)
    path = os.path.join(audit_dir, KEY_FILE)
    try:
        with open(path, "rb") as handle:
            key = handle.read()
        if len(key) != 32:
            raise ValueError("the local AI audit key file is corrupted")
        return key
    except FileNotFoundError:
        key = os.urandom(32)
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(key)
        return key


def retention_limit():
    try:
        return max(1, min(100_000, int(os.environ.get("VERDICT_AI_AUDIT_MAX_RECORDS", "500"))))
    except ValueError:
        return 500


def append_audit(audit_dir, record):
    key = load_key(audit_dir)
    line = seal(key, json.dumps(record, ensure_ascii=False, separators=(",", ":")))
    path = os.path.join(audit_dir, LOG_FILE)
    lines = []
    if os.path.exists(path):
        with open(path, "r", encoding="ascii") as handle:
            lines = [row.strip() for row in handle if row.strip()]
    limit = retention_limit()
    lines = (lines + [line])[-limit:]
    temporary = path + ".tmp"
    with open(temporary, "w", encoding="ascii") as handle:
        handle.write("\n".join(lines) + "\n")
    os.replace(temporary, path)
    return hashlib.sha256(line.encode("ascii")).hexdigest()[:16]


def actor_digest(actor):
    value = str(actor or "").strip()
    return "sha256:" + hashlib.sha256(value.encode("utf-8")).hexdigest()[:16] if value else "anonymous"


def handle_request(request):
    if not isinstance(request, dict):
        request = {}
    conversation = str(request.get("conversation") or "")
    system_instruction = str(request.get("systemInstruction") or "")
    if len(conversation) + len(system_instruction) > MAX_REQUEST_CHARS:
        return {"allowed": False, "reason": "This request is too large to review responsibly. Shorten it and try again."}

    clean_conversation, first_count = redact(conversation)
    clean_system, second_count = redact(system_instruction)
    redactions = first_count + second_count
    prompt_digest = hashlib.sha256((system_instruction + "\n" + conversation).encode("utf-8")).hexdigest()

    audited = True
    audit_error = ""
    audit_id = ""
    try:
        audit_id = append_audit(audit_dir, {
            "v": 1,
            "at": time.strftime("%Y-%m-%dT%H:%M", time.gmtime()),
            "task": str(request.get("task") or "general")[:60],
            "actor": actor_digest(request.get("actor")),
            "prompt": prompt_digest,
            "redactions": redactions,
            "chars": len(conversation) + len(system_instruction),
            "decision": "allowed",
            "systemInstruction": clean_system,
            "conversation": clean_conversation,
        })
    except (OSError, ValueError) as error:
        audited = False
        audit_error = type(error).__name__

    result = {
        "allowed": True,
        "conversation": clean_conversation,
        "systemInstruction": clean_system,
        "redactions": redactions,
        "audited": audited,
        "auditId": audit_id,
    }
    if audit_error:
        result["auditError"] = audit_error
    return result


def decrypt_audit(audit_dir):
    path = os.path.join(audit_dir, LOG_FILE)
    records, invalid = [], 0
    if os.path.exists(path):
        key = load_key(audit_dir)
        with open(path, "r", encoding="ascii") as handle:
            for row in handle:
                row = row.strip()
                if not row:
                    continue
                try:
                    records.append(json.loads(open_record(key, row)))
                except (ValueError, json.JSONDecodeError):
                    invalid += 1
    return {"records": records, "invalid": invalid}


def main(argv):
    global audit_dir
    arguments = [item for item in argv[1:]]
    if "--audit-path" in arguments:
        index = arguments.index("--audit-path")
        audit_dir = arguments[index + 1] if index + 1 < len(arguments) else audit_dir
    if "--decrypt-audit" in arguments:
        json.dump(decrypt_audit(audit_dir), sys.stdout)
        return 0
    try:
        request = json.load(sys.stdin)
    except (json.JSONDecodeError, UnicodeDecodeError):
        request = {}
    json.dump(handle_request(request), sys.stdout)
    return 0


audit_dir = os.environ.get("VERDICT_AI_AUDIT_DIR", "").strip() or DEFAULT_AUDIT_DIR

if __name__ == "__main__":
    sys.exit(main(sys.argv))

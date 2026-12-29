# A real client (FR-MAIL-053-c3): Python's imaplib against a local server hosting the session. It
# selects INBOX, says "ready", waits for a line on stdin, and then fetches message 1 and sends NOOP.
# What imaplib said goes to stdout as one JSON line.
import imaplib
import json
import sys

client = imaplib.IMAP4("127.0.0.1", int(sys.argv[1]))
client.login(sys.argv[2], "pw")
client.select("INBOX")
print("ready", flush=True)
sys.stdin.readline()
fetched, data = client.fetch("1", "(BODY.PEEK[])")
noop, _ = client.noop()
client.logout()
print(json.dumps({"fetch": fetched, "text": data[0].decode("latin-1"), "noop": noop}))

# A real client (form 01a19de8, Tests): Python's smtplib against a local server hosting the session.
# The message on stdin is sent on one connection; what smtplib said goes to stdout as one JSON line.
import json
import smtplib
import sys

sending = json.load(sys.stdin)
client = smtplib.SMTP()
client.connect("127.0.0.1", int(sys.argv[1]))
client.ehlo("client.example")
client.login("user", "password")
refused = client.sendmail(sending["from"], sending["to"], sending["message"].encode("latin-1"))
client.quit()
print(json.dumps(refused))

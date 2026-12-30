// The deployable Worker for the facts only a real IMAP session or submission settles (forms 01a19daa
// and 01a19de8). It is the one place `cloudflare:workers` and `cloudflare:email` are imported; the
// package takes the base class, the message and the login as arguments. A mail app logs in with an app
// password that add-login.ts made (research 01a2c369). better-auth has no route here: the Worker answers
// only `/imap` and `/submit`.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import { appPasswordLogin, type VerifyApi } from "@rafters/mail-auth-app-password";
import { imapObjects, imapWorker, submitObject } from "@rafters/mail-cloudflare";
import { betterAuth } from "better-auth";
import { exampleOptions, HOST, type ExampleEnv } from "./auth.ts";

const auth = betterAuth(exampleOptions(env as unknown as ExampleEnv));
const api = auth.api as unknown as VerifyApi;

const { ImapSession, ImapMailbox } = imapObjects(
  DurableObject,
  appPasswordLogin(api, HOST, { imap: ["connect"] }),
);
export const SubmitSession = submitObject(
  DurableObject,
  (from, to, raw) => new EmailMessage(from, to, raw),
  appPasswordLogin(api, HOST, { smtp: ["send"] }),
);
export { ImapSession, ImapMailbox };
export default imapWorker();

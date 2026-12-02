import { expect, test } from "vite-plus/test";
import { RESEND_SMTP, resendLogin } from "../src/index.ts";

test("the submission settings are Resend's", () => {
  expect(RESEND_SMTP).toEqual({ hostname: "smtp.resend.com", port: 465 });
  expect(resendLogin("re_key")).toEqual({ user: "resend", password: "re_key" });
});

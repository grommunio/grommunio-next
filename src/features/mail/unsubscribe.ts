// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { sendMail } from "../../api/messages";
import type { UnsubscribeInfo } from "./utils";

// "sent": the sender was told, "page": its unsubscribe page was opened for the user to finish
export async function requestUnsubscribe(info: UnsubscribeInfo): Promise<"sent" | "page"> {
  if (info.oneClick && info.url) {
    try {
      // The answer of a foreign server cannot be read, RFC 8058 senders need none
      await fetch(info.url, {
        method: "POST",
        mode: "no-cors",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      });
      return "sent";
    } catch {
      // Not reachable from here, use what else the sender offers
    }
  }
  if (info.mailto) {
    await sendMail({
      toRecipients: info.mailto.to,
      ccRecipients: info.mailto.cc,
      bccRecipients: info.mailto.bcc,
      subject: info.mailto.subject || "unsubscribe",
      body: { contentType: "text", content: info.mailto.body },
    });
    return "sent";
  }
  window.open(info.url, "_blank", "noopener,noreferrer");
  return "page";
}

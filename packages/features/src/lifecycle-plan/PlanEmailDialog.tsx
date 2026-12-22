// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useMemo } from "react";
import { billingSample, lifecyclePlanEmails, lifecyclePlanEvent, renderEmailDesign, type LifecyclePlanItem } from "@senlo/core";
import { Dialog } from "@senlo/ui";
import { EmailFrame } from "../shared/EmailFrame";

/** An email of an automation that is not added yet, with sample values and a stand-in where the product's name is not known. */
export function PlanEmailDialog({
  item,
  emailRef,
  productName,
  onClose,
}: {
  item: LifecyclePlanItem;
  emailRef: string;
  productName: string;
  onClose: () => void;
}) {
  const email = useMemo(() => {
    const brand = { productName: productName || "Your product", appUrl: "https://example.com/app" };
    const found = lifecyclePlanEmails(item.id, brand).find((e) => e.ref === emailRef);
    if (!found) return null;
    const data = { custom: billingSample(lifecyclePlanEvent(item)), unsubscribeUrl: "#" };
    return { subject: found.subject, html: renderEmailDesign(found.design, { title: found.subject, data }) };
  }, [item, emailRef, productName]);

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title={email?.subject ?? emailRef}
      description="With your product's name and links once you add it. Every word can be changed in the editor."
    >
      {email && <EmailFrame title={email.subject} html={email.html} className="h-[55vh]" />}
    </Dialog>
  );
}

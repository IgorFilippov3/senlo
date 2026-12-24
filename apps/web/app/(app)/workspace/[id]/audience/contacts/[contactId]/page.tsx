// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ContactScreen } from "@senlo/features";
import { loadContactPage, type ContactPageProps } from "@senlo/next";
import { host } from "@/lib/host";

export default async function ContactPage(props: ContactPageProps) {
  return <ContactScreen {...await loadContactPage(host, props)} />;
}

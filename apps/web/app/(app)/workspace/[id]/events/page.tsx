// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { EventsScreen } from "@senlo/features";
import { loadEventsPage } from "@senlo/next";
import { host } from "@/lib/host";

export default async function EventsPage(props: { params: Promise<{ id: string }> }) {
  return <EventsScreen {...await loadEventsPage(host, props)} />;
}

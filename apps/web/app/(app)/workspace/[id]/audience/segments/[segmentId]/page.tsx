// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { SegmentScreen } from "@senlo/features";
import { loadSegmentPage, type SegmentPageProps } from "@senlo/next";
import { host } from "@/lib/host";

export default async function SegmentPage(props: SegmentPageProps) {
  return <SegmentScreen {...await loadSegmentPage(host, props)} />;
}

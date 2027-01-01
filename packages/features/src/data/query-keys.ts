/** Every query key the data hooks use, so invalidation has one place to look. */
export const queryKeys = {
  projects: {
    all: ["projects"] as const,
    lists: () => [...queryKeys.projects.all, "list"] as const,
    detail: (id: number) => [...queryKeys.projects.all, "detail", id] as const,
    logRetention: (id: number) => [...queryKeys.projects.all, "logRetention", id] as const,
    automationSettings: (id: number) => [...queryKeys.projects.all, "automationSettings", id] as const,
  },
  templates: {
    all: ["templates"] as const,
    lists: () => [...queryKeys.templates.all, "list"] as const,
    byProject: (projectId: number) => [...queryKeys.templates.lists(), projectId] as const,
    preview: (id: number, sample?: Record<string, unknown>) => [...queryKeys.templates.all, "preview", id, sample ?? null] as const,
  },
  campaigns: {
    all: ["campaigns"] as const,
    lists: () => [...queryKeys.campaigns.all, "list"] as const,
    byProject: (projectId: number) => [...queryKeys.campaigns.lists(), "project", projectId] as const,
    emailDefaults: (projectId: number) => [...queryKeys.campaigns.all, "emailDefaults", projectId] as const,
    detail: (id: number) => [...queryKeys.campaigns.all, "detail", id] as const,
    events: (campaignId: number, params: Record<string, unknown>) =>
      [...queryKeys.campaigns.detail(campaignId), "events", params] as const,
    links: (campaignId: number) => [...queryKeys.campaigns.detail(campaignId), "links"] as const,
    timeSeries: (campaignId: number, options: Record<string, unknown>) =>
      [...queryKeys.campaigns.detail(campaignId), "time-series", options] as const,
  },
  emailProviders: {
    all: ["email-providers"] as const,
    list: () => [...queryKeys.emailProviders.all, "list"] as const,
  },
  apiKeys: {
    all: ["api-keys"] as const,
    byProject: (projectId: number) => [...queryKeys.apiKeys.all, "project", projectId] as const,
  },
  contacts: {
    all: ["contacts"] as const,
    list: (projectId: number, filter: Record<string, unknown>) => [...queryKeys.contacts.all, "list", projectId, filter] as const,
    timeline: (contactId: number) => [...queryKeys.contacts.all, "timeline", contactId] as const,
  },
  segments: {
    all: ["segments"] as const,
    byProject: (projectId: number) => [...queryKeys.segments.all, "project", projectId] as const,
    detail: (id: number) => [...queryKeys.segments.all, "detail", id] as const,
    uses: (id: number) => [...queryKeys.segments.all, "uses", id] as const,
    preview: (projectId: number, rules: unknown) => [...queryKeys.segments.all, "preview", projectId, rules] as const,
  },
  suppressions: {
    all: ["suppressions"] as const,
    byProject: (projectId: number) => [...queryKeys.suppressions.all, "project", projectId] as const,
  },
  dashboard: {
    all: ["dashboard"] as const,
    data: (projectId: number, days: number, eventLimit: number) =>
      [...queryKeys.dashboard.all, projectId, days, eventLimit] as const,
  },
  events: {
    all: ["events"] as const,
    byProject: (projectId: number) => [...queryKeys.events.all, "project", projectId] as const,
  },
  siteTracking: {
    all: ["siteTracking"] as const,
    byProject: (projectId: number) => [...queryKeys.siteTracking.all, projectId] as const,
  },
  integrations: {
    all: ["integrations"] as const,
    byProject: (projectId: number) => [...queryKeys.integrations.all, "project", projectId] as const,
    webhooks: (projectId: number, provider: string) => [...queryKeys.integrations.byProject(projectId), "webhooks", provider] as const,
  },
  workflows: {
    all: ["workflows"] as const,
    lists: () => [...queryKeys.workflows.all, "list"] as const,
    byProject: (projectId: number) => [...queryKeys.workflows.lists(), projectId] as const,
    /** Under the lists: whatever adds, deletes or turns on an automation changes the plan too. */
    lifecyclePlan: (projectId: number) => [...queryKeys.workflows.lists(), "lifecyclePlan", projectId] as const,
    stats: (id: number) => [...queryKeys.workflows.all, "stats", id] as const,
    runStats: (id: number) => [...queryKeys.workflows.all, "runStats", id] as const,
    report: (id: number, days: number, interval: string, channel: string | null) =>
      [...queryKeys.workflows.all, "report", id, days, interval, channel] as const,
    sent: (id: number, filter: Record<string, unknown>) => [...queryKeys.workflows.all, "sent", id, filter] as const,
    abTests: (id: number) => [...queryKeys.workflows.all, "abTests", id] as const,
    connect: (id: number) => [...queryKeys.workflows.all, "connect", id] as const,
    allFieldSuggestions: () => [...queryKeys.workflows.all, "fieldSuggestions"] as const,
    fieldSuggestions: (projectId: number, eventName: string | null) =>
      [...queryKeys.workflows.allFieldSuggestions(), projectId, eventName] as const,
    runs: (id: number, filter: Record<string, unknown>) => [...queryKeys.workflows.all, "runs", id, filter] as const,
    allRuns: () => [...queryKeys.workflows.all, "runs"] as const,
    run: (runId: number) => [...queryKeys.workflows.all, "run", runId] as const,
    contactRuns: (projectId: number, email: string) =>
      [...queryKeys.workflows.all, "contactRuns", projectId, email] as const,
  },
} as const;

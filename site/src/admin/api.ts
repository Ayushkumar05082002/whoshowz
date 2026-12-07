/** Typed calls to /v1/admin/*. Bodies and queries follow _shared/admin-contract.ts (snake_case). */
import type {
  AdminBookingDetailDTO, AdminBookingDTO, AdminEventDetailDTO, AdminEventDTO, AdminMeDTO, AdminPaymentDTO, AnalyticsDTO, AuditDTO,
  AudienceCountDTO, AudienceInput, BannerDTO, CampaignDTO, CityRowDTO, InterestNotifyDTO, MessageStatsDTO, NotificationDTO, TemplateDTO, DashboardDTO, EventFieldsInput, FaqDTO, FormatRowDTO, InterestDTO, NoteDTO, Page, PaymentSummaryDTO,
  PersonDetailDTO, PersonDTO, PodInputT, PodsBoardDTO, RosterGuestDTO, SearchDTO, SettingsDTO, StaffDTO, SystemDTO, UploadDTO, VenueDTO,
} from '@shared/admin-contract.ts';
import type { Role } from '@shared/admin-perms.ts';
import type { AdminBackend } from './backend.ts';

export type Query = Record<string, string | number | boolean | null | undefined>;

export function qs(q: Query = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

const enc = encodeURIComponent;

export function createApi(b: AdminBackend) {
  const get = <T>(path: string, q?: Query) => b.request<T>('GET', `/v1/admin${path}${qs(q)}`);
  const text = (path: string, q?: Query) => b.request<string>('GET', `/v1/admin${path}${qs(q)}`, { text: true });
  const post = <T>(path: string, body: unknown = {}) => b.request<T>('POST', `/v1/admin${path}`, { body });
  const put = <T>(path: string, body: unknown) => b.request<T>('PUT', `/v1/admin${path}`, { body });
  const patch = <T>(path: string, body: unknown) => b.request<T>('PATCH', `/v1/admin${path}`, { body });
  const del = (path: string) => b.request<void>('DELETE', `/v1/admin${path}`);

  return {
    me: () => get<AdminMeDTO>('/me'),
    search: (q: string) => get<SearchDTO>('/search', { q }),
    dashboard: (city?: string | null) => get<DashboardDTO>('/dashboard', { city }),
    analytics: (q: { from: string; to: string; city?: string | null }) => get<AnalyticsDTO>('/analytics', q),
    system: () => get<SystemDTO>('/system'),

    events: {
      list: (q: Query) => get<Page<AdminEventDTO>>('/events', q),
      get: (id: string) => get<AdminEventDetailDTO>(`/events/${enc(id)}`),
      create: (data: Partial<EventFieldsInput>) => post<AdminEventDetailDTO>('/events', data),
      update: (id: string, p: Partial<EventFieldsInput>, expected: string | null) =>
        patch<AdminEventDetailDTO>(`/events/${enc(id)}`, { patch: p, expected_updated_at: expected }),
      publish: (id: string) => post<AdminEventDetailDTO>(`/events/${enc(id)}/publish`),
      unpublish: (id: string) => post<AdminEventDetailDTO>(`/events/${enc(id)}/unpublish`),
      cancel: (id: string, reason: string, notify: boolean) => post<AdminEventDetailDTO>(`/events/${enc(id)}/cancel`, { reason, notify }),
      duplicate: (id: string, startsAt: string) => post<AdminEventDetailDTO>(`/events/${enc(id)}/duplicate`, { starts_at: startsAt }),
      remove: (id: string) => del(`/events/${enc(id)}`),
      roster: (id: string) => get<RosterGuestDTO[]>(`/events/${enc(id)}/roster`),
      rosterCsv: (id: string) => text(`/events/${enc(id)}/roster`, { format: 'csv' }),
      interest: (id: string) => get<InterestDTO[]>(`/events/${enc(id)}/interest`),
      notifyInterest: (id: string) => post<InterestNotifyDTO>(`/events/${enc(id)}/interest/notify`),
      note: (id: string, body: string) => post<NoteDTO>(`/events/${enc(id)}/notes`, { body }),
      attendance: (id: string, items: Array<{ booking_id: string; attendance: 'attended' | 'no_show' | null }>) =>
        post<{ marked: number }>(`/events/${enc(id)}/attendance`, { items }),
    },

    pods: {
      get: (eventId: string) => get<PodsBoardDTO>(`/events/${enc(eventId)}/pods`),
      save: (eventId: string, version: number, pods: PodInputT[]) => put<PodsBoardDTO>(`/events/${enc(eventId)}/pods`, { version, pods }),
      finalize: (eventId: string, version: number, force: boolean, notify: boolean) =>
        post<PodsBoardDTO>(`/events/${enc(eventId)}/pods/finalize`, { version, force, notify }),
      unfinalize: (eventId: string) => post<PodsBoardDTO>(`/events/${enc(eventId)}/pods/unfinalize`),
    },

    formats: {
      list: () => get<FormatRowDTO[]>('/formats'),
      save: (key: string, data: Record<string, unknown>) => put<FormatRowDTO>(`/formats/${enc(key)}`, data),
      remove: (key: string) => del(`/formats/${enc(key)}`),
    },

    venues: {
      list: (q: Query = {}) => get<VenueDTO[]>('/venues', q),
      get: (id: string) => get<VenueDTO>(`/venues/${enc(id)}`),
      create: (data: Record<string, unknown>) => post<VenueDTO>('/venues', data),
      update: (id: string, p: Record<string, unknown>, expected: string | null) =>
        patch<VenueDTO>(`/venues/${enc(id)}`, { patch: p, expected_updated_at: expected }),
      remove: (id: string) => del(`/venues/${enc(id)}`),
    },

    cities: {
      list: () => get<CityRowDTO[]>('/cities'),
      save: (slug: string, data: Record<string, unknown>) => put<CityRowDTO>(`/cities/${enc(slug)}`, data),
      remove: (slug: string) => del(`/cities/${enc(slug)}`),
    },

    content: {
      list: () => get<{ banners: BannerDTO[]; faqs: FaqDTO[] }>('/content'),
      createBanner: (data: Record<string, unknown>) => post<BannerDTO>('/banners', data),
      updateBanner: (id: string, p: Record<string, unknown>, expected: string | null) =>
        patch<BannerDTO>(`/banners/${enc(id)}`, { patch: p, expected_updated_at: expected }),
      removeBanner: (id: string) => del(`/banners/${enc(id)}`),
      createFaq: (data: Record<string, unknown>) => post<FaqDTO>('/faqs', data),
      updateFaq: (id: string, p: Record<string, unknown>, expected: string | null) =>
        patch<FaqDTO>(`/faqs/${enc(id)}`, { patch: p, expected_updated_at: expected }),
      removeFaq: (id: string) => del(`/faqs/${enc(id)}`),
      reorderFaqs: (ids: string[]) => post<{ ok: true }>('/faqs/reorder', { ids }),
    },

    uploads: {
      sign: (folder: 'events' | 'venues' | 'banners' | 'formats', contentType: string, bytes: number) =>
        post<UploadDTO>('/uploads', { folder, content_type: contentType, bytes }),
    },

    settings: {
      get: () => get<SettingsDTO>('/settings'),
      update: (values: Record<string, unknown>) => patch<SettingsDTO>('/settings', values),
    },

    users: {
      list: (q: Query) => get<Page<PersonDTO>>('/users', q),
      get: (id: string) => get<PersonDetailDTO>(`/users/${enc(id)}`),
      updateProfile: (id: string, p: Record<string, unknown>) => patch<PersonDetailDTO>(`/users/${enc(id)}/profile`, p),
      suspend: (id: string, reason: string) => post<PersonDTO>(`/users/${enc(id)}/suspend`, { reason }),
      unsuspend: (id: string) => post<PersonDTO>(`/users/${enc(id)}/unsuspend`),
      unlockQuiz: (id: string) => post<unknown>(`/users/${enc(id)}/unlock-quiz`),
      note: (id: string, body: string) => post<NoteDTO>(`/users/${enc(id)}/notes`, { body }),
      export: (id: string) => text(`/users/${enc(id)}/export`),
      remove: (id: string) => del(`/users/${enc(id)}`),
    },

    bookings: {
      list: (q: Query) => get<Page<AdminBookingDTO>>('/bookings', q),
      get: (id: string) => get<AdminBookingDetailDTO>(`/bookings/${enc(id)}`),
      comp: (body: { event_id: string; user_id: string; reason: string; override: boolean }) => post<AdminBookingDTO>('/bookings', body),
      cancel: (id: string, body: { refund: boolean; reason: string; note?: string | null; notify: boolean }) =>
        post<AdminBookingDTO>(`/bookings/${enc(id)}/cancel`, body),
      transfer: (id: string, toEventId: string, override: boolean) =>
        post<AdminBookingDTO>(`/bookings/${enc(id)}/transfer`, { to_event_id: toEventId, override }),
      note: (id: string, body: string) => post<NoteDTO>(`/bookings/${enc(id)}/notes`, { body }),
    },

    payments: {
      list: (q: Query) => get<Page<AdminPaymentDTO>>('/payments', q),
      csv: (q: Query) => text('/payments', { ...q, format: 'csv' }),
      summary: (q: Query = {}) => get<PaymentSummaryDTO>('/payments/summary', q),
      refund: (id: string, keepSeat: boolean, note: string) => post<AdminPaymentDTO>(`/payments/${enc(id)}/refund`, { keep_seat: keepSeat, note }),
      retry: (id: string) => post<AdminPaymentDTO>(`/payments/${enc(id)}/retry-refund`),
      markRefunded: (id: string, refundId: string | null, note: string) =>
        post<AdminPaymentDTO>(`/payments/${enc(id)}/mark-refunded`, { refund_id: refundId, note }),
      attach: (id: string, bookingId: string) => post<AdminPaymentDTO>(`/payments/${enc(id)}/attach`, { booking_id: bookingId }),
    },

    staff: {
      list: () => get<StaffDTO[]>('/staff'),
      invite: (email: string, role: Role) => post<StaffDTO>('/staff', { email, role }),
      update: (id: string, role: Role, status: 'active' | 'suspended') => patch<StaffDTO>(`/staff/${enc(id)}`, { role, status }),
      remove: (id: string) => del(`/staff/${enc(id)}`),
      resetMfa: (id: string) => post<{ removed: number }>(`/staff/${enc(id)}/reset-mfa`),
    },

    audit: (q: Query) => get<Page<AuditDTO>>('/audit', q),

    messages: {
      list: (q: Query) => get<Page<NotificationDTO>>('/notifications', q),
      retry: (id: string) => post<NotificationDTO>(`/notifications/${enc(id)}/retry`),
      stats: () => get<MessageStatsDTO>('/messages/stats'),
    },

    templates: {
      list: () => get<TemplateDTO[]>('/templates'),
      update: (key: string, p: Record<string, unknown>, expected: string | null) =>
        patch<TemplateDTO>(`/templates/${enc(key)}`, { patch: p, expected_updated_at: expected }),
      test: (key: string, draft: { email_subject?: string; email_body?: string }) =>
        post<{ sent: true; to: string }>(`/templates/${enc(key)}/test`, draft),
    },

    campaigns: {
      list: () => get<CampaignDTO[]>('/campaigns'),
      get: (id: string) => get<CampaignDTO>(`/campaigns/${enc(id)}`),
      create: (body: Record<string, unknown>) => post<CampaignDTO>('/campaigns', body),
      update: (id: string, body: Record<string, unknown>, expected: string | null) =>
        put<CampaignDTO>(`/campaigns/${enc(id)}`, { ...body, expected_updated_at: expected }),
      audience: (audience: AudienceInput) => post<AudienceCountDTO>('/campaigns/audience', { audience }),
      send: (id: string, at: string | null) => post<CampaignDTO>(`/campaigns/${enc(id)}/send`, { at }),
      cancel: (id: string) => post<CampaignDTO | null>(`/campaigns/${enc(id)}/cancel`),
      test: (id: string) => post<{ sent: true; to: string }>(`/campaigns/${enc(id)}/test`),
    },
  };
}

export type Api = ReturnType<typeof createApi>;

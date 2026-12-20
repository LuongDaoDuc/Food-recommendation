import { useEffect, useRef } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Announcement, AppNotification, notificationApi } from '../api/endpoints';
import { t, useLang } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { dateTime, ErrorBox } from '../ui';

/** The words of one notice; the Backend sends only its kind and what it points to. */
export function noticeText(item: AppNotification): { text: string; link: string; linkText: string } {
  const title = item.title ?? '';
  if (item.kind === 'premium_ending') {
    // Ch.144: Premium does not renew by itself; the notice comes 7 days before it ends.
    const text = item.endsAt
      ? t('Your Premium ends on {date}. It does not renew by itself.', { date: dateTime(item.endsAt) })
      : t('Your Premium ends soon. It does not renew by itself.');
    return { text, link: '/account#service-plan', linkText: t('Add a Premium period') };
  }
  if (item.kind === 'report_closed') {
    const text = item.outcome === 'dismissed'
      ? t('Your report about {recipe} was checked. No problem was found.', { recipe: title })
      : item.recipeHidden
        ? t('Your report about {recipe} was handled. The recipe is now hidden.', { recipe: title })
        : t('Your report about {recipe} was handled.', { recipe: title });
    return { text, link: '/reports', linkText: t('See your reports') };
  }
  const text = item.kind === 'support_answered'
    ? t('Your question “{subject}” has an answer.', { subject: title })
    : t('Your question “{subject}” was closed by an administrator.', { subject: title });
  return { text, link: `/support/${item.refId}`, linkText: t('Open the question') };
}

function AnnouncementCard({ item, lang, fresh }: { item: Announcement; lang: 'en' | 'vi'; fresh: boolean }) {
  const vi = lang === 'vi';
  return (
    <li className={`card announcement${fresh ? ' unread' : ''}`} data-announcement={item.id}>
      <h2>{vi ? item.titleVi : item.titleEn}</h2>
      <p className="announcement-body">{vi ? item.bodyVi : item.bodyEn}</p>
      <p className="muted small">
        {fresh && <><span className="pill ok">{t('New')}</span>{' '}</>}
        {t('From the administrators, {time}.', { time: dateTime(item.createdAt) })}
      </p>
    </li>
  );
}

/** Ch.133 (U4, A5): notices and announcements. Opening the page marks what it shows as read. */
export function NotificationsPage() {
  const lang = useLang();
  const [page, go] = usePage();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['notifications', 'list', page], queryFn: () => notificationApi.list(page), placeholderData: keepPreviousData,
  });
  // What was unread when it was first shown keeps its "New" mark on this visit.
  const fresh = useRef(new Set<string>());
  const data = list.data;
  useEffect(() => {
    if (!data || list.isPlaceholderData) return;
    const notificationIds = data.items.filter((item) => !item.read).map((item) => item.id);
    const announcementIds = data.announcements.filter((item) => !item.read).map((item) => item.id);
    if (notificationIds.length + announcementIds.length === 0) return;
    [...notificationIds, ...announcementIds].forEach((id) => fresh.current.add(id));
    void notificationApi.markRead({ notificationIds, announcementIds })
      .then((result) => queryClient.setQueryData(['notifications', 'unread'], result))
      .catch(() => { /* the bell keeps its number; nothing else depends on it */ });
  }, [data, list.isPlaceholderData, queryClient]);
  const isFresh = (item: { id: string; read: boolean }) => !item.read || fresh.current.has(item.id);
  return (
    <section>
      <PageTitle>{t('Notifications')}</PageTitle>
      <p className="muted">
        {t('Answers to your support questions, the outcome of your recipe reports, and announcements from the administrators. Nothing is sent by email.')}
      </p>
      <ErrorBox error={list.error} />
      {list.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {data && data.announcements.length > 0 && (
        <ul className="report-list announcements" aria-label={t('Announcements')}>
          {data.announcements.map((item) => <AnnouncementCard key={item.id} item={item} lang={lang} fresh={isFresh(item)} />)}
        </ul>
      )}
      {data?.total === 0 && <p className="muted">{t('You have no notifications yet.')}</p>}
      {data && data.items.length > 0 && (
        <ul className="report-list notices">
          {data.items.map((item) => {
            const { text, link, linkText } = noticeText(item);
            return (
              <li key={item.id} className={`card notice${isFresh(item) ? ' unread' : ''}`} data-notice={item.id}>
                <p>{isFresh(item) && <><span className="pill ok">{t('New')}</span>{' '}</>}{text}</p>
                <p className="muted small">{dateTime(item.createdAt)}. <Link to={link}>{linkText}</Link></p>
              </li>
            );
          })}
        </ul>
      )}
      <Pager name={t('Notification pages')} page={page} data={data} busy={list.isFetching} go={go} />
    </section>
  );
}

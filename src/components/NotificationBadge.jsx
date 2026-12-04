export default function NotificationBadge({ count, floating = false }) {
  if (!count) return null
  return <span data-notification-count={count} aria-label={count + ' avisos não lidos'}
    className={`grid h-5 min-w-5 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white
      ${floating ? 'absolute -right-1 -top-1 ring-2 ring-white' : ''}`}>
    {count > 99 ? '99+' : count}
  </span>
}

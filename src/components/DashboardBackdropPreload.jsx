'use client'

import { usePathname } from 'next/navigation'

export default function DashboardBackdropPreload() {
  const pathname = usePathname()
  if (pathname !== '/cliente' && pathname !== '/corre') return null

  return (
    <>
      <link
        rel="preload"
        as="image"
        type="image/webp"
        href="/cliente-home-map-bg-v3-mobile.webp"
        media="not all and (min-width: 768px)"
      />
      <link
        rel="preload"
        as="image"
        type="image/webp"
        href="/cliente-home-map-bg-v3.webp"
        media="(min-width: 768px)"
      />
    </>
  )
}

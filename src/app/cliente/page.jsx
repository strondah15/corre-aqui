'use client'

import { useRouter } from 'next/navigation'
import ClienteHome from '@/components/ClienteHome'
import Mapadinamico from '@/components/Mapadinamico'
import { APP_MODE_PICKER_HREF } from '@/lib/appMode'

export default function ClientePage() {
  const router = useRouter()

  return <Mapadinamico initialMode="cliente" clientHome={ClienteHome} onBackToMode={() => router.replace(APP_MODE_PICKER_HREF)} />
}

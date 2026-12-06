'use client'

import { useRouter } from 'next/navigation'
import Mapadinamico from '@/components/Mapadinamico'
import { APP_MODE_PICKER_HREF } from '@/lib/appMode'

export default function CorrePage() {
  const router = useRouter()

  return <Mapadinamico initialMode="corre" onBackToMode={() => router.replace(APP_MODE_PICKER_HREF)} />
}

'use client'

import { useRouter } from 'next/navigation'
import Mapadinamico from '@/components/Mapadinamico'

export default function CorrePage() {
  const router = useRouter()

  return <Mapadinamico initialMode="corre" onBackToMode={() => router.replace('/')} />
}

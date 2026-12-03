'use client'

import { useRouter } from 'next/navigation'
import Mapadinamico from '@/components/Mapadinamico'

export default function ClientePage() {
  const router = useRouter()

  return <Mapadinamico initialMode="cliente" onBackToMode={() => router.replace('/')} />
}

'use client'

import { useRouter } from 'next/navigation'
import ClienteHome from '@/components/ClienteHome'
import Mapadinamico from '@/components/Mapadinamico'

export default function ClientePage() {
  const router = useRouter()

  return <Mapadinamico initialMode="cliente" clientHome={ClienteHome} onBackToMode={() => router.replace('/')} />
}

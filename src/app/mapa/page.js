'use client'
import dynamic from 'next/dynamic'

const Mapadinamico = dynamic(() => import('@/components/Mapadinamico'), {
  ssr: false,
})

export default function Page() {
  return <Mapadinamico initialMode="cliente" />
}

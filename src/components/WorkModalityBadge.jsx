import { WORK_MODALITIES } from '@/lib/workModalities'

export const WORK_MODALITY_TONES = {
  corre: 'bg-amber-100 text-amber-950',
  profissional: 'bg-blue-100 text-blue-900',
}

export default function WorkModalityBadge({ mode }) {
  const modality = WORK_MODALITIES[mode]
  return <span className={'inline-flex w-fit items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ' +
    (WORK_MODALITY_TONES[mode] || 'bg-slate-100 text-slate-700')}>
    {modality?.label || 'Corre ou Profissional'}
  </span>
}

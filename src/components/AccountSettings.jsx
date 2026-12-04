'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { auth } from '@/lib/firebase'
import { saveAccountPreference } from '@/lib/accountClient'
import { acceptsImmediateWork, allowsAccountNotifications, readAccountPrivacy, readNotificationPreferences } from '@/lib/accountPreferences'
import { createPushDeviceApiClient } from '@/lib/pushDeviceApiClient'
import { useNotificationFeed } from './NotificationFeedProvider'
import { AccountIcon, AccountRow, AccountSwitch } from './AccountNavigation'
import WorkAvailabilitySettings from './WorkAvailabilitySettings'

const devicesApi = createPushDeviceApiClient({ getCurrentUser: () => auth.currentUser })
const options = [
  ['orders', 'bolt', 'Novos pedidos'], ['messages', 'chat', 'Mensagens'],
  ['professionalRequests', 'briefcase', 'Solicitações profissionais'], ['schedules', 'calendar', 'Agenda'],
  ['proposals', 'wallet', 'Propostas de valor'], ['attendances', 'list', 'Andamento dos atendimentos'], ['reviews', 'star', 'Avaliações'],
]

function PreferenceRow({ icon, title, description, checked, disabled, onChange }) {
  return <AccountRow icon={icon} title={title} description={description}><AccountSwitch {...{ title, checked, disabled, onChange }} /></AccountRow>
}

function SettingsSection({ name, title, icon, open, flip, children }) {
  const regionId = useId()
  return (
    <section className="border-b border-slate-200" data-settings-section={name}>
      <h2>
        <button type="button" onClick={flip} aria-expanded={open} aria-controls={regionId}
          className="flex min-h-14 w-full items-center gap-3 px-2 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-blue-700 sm:px-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-700"><AccountIcon name={icon} /></span>
          <span className="flex-1 text-[15px] font-black text-blue-950">{title}</span>
          <AccountIcon name="down" className={`size-4 shrink-0 text-blue-700 ${open ? 'rotate-180' : ''}`} />
        </button>
      </h2>
      <div id={regionId} hidden={!open} className="pb-2">{open ? children : null}</div>
    </section>
  )
}

function LocationPermission() {
  const [state, setState] = useState('unknown')
  const [asking, setAsking] = useState(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    let result
    const update = () => { if (alive.current) setState(result.state) }
    if (!navigator.geolocation) setState('unsupported')
    else navigator.permissions?.query({ name: 'geolocation' }).then((permission) => {
      if (!alive.current) return
      result = permission
      update()
      result.addEventListener('change', update)
    }).catch(() => {})
    return () => { alive.current = false; result?.removeEventListener('change', update) }
  }, [])

  function request() {
    setAsking(true)
    const complete = (next) => { if (alive.current) { setState(next); setAsking(false) } }
    // The browser may return coordinates; this permission check discards them.
    navigator.geolocation.getCurrentPosition(() => complete('granted'), (error) => complete(error.code === 1 ? 'denied' : 'unavailable'), { timeout: 8_000, maximumAge: 0 })
  }

  const labels = {
    granted: 'Acesso permitido neste navegador.', denied: 'Libere a localização nas permissões do site.',
    unsupported: 'A localização está indisponível neste navegador.', unavailable: 'Não foi possível obter a localização. Tente novamente.',
  }
  const canRequest = state !== 'granted' && state !== 'denied' && state !== 'unsupported'
  return <AccountRow icon="pin" title="Permissão de localização" description={asking ? 'Consultando permissão…' : labels[state] || 'O navegador controla o acesso à localização.'}>
    {canRequest ? <button type="button" disabled={asking} onClick={request} className="min-h-11 shrink-0 px-1 text-xs font-black text-blue-800 disabled:opacity-45">Solicitar acesso</button> : null}
  </AccountRow>
}

function RegisteredDevices({ uid, push }) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState(null)
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const lock = useRef(false)

  async function execute(id = '') {
    if (lock.current) return
    lock.current = true
    setOpen(true)
    setPending(id || 'list')
    setError('')
    try {
      if (id && id === push.deviceId) {
        if (!await push.toggle(false)) throw new Error('Não foi possível desativar o push deste dispositivo.')
      } else if (id) await devicesApi.disable(uid, id)
      const data = await devicesApi.list(uid)
      setResult(data.devices || [])
    } catch (error) {
      setError(error?.message || 'Não foi possível carregar os dispositivos.')
    } finally { lock.current = false; setPending('') }
  }

  return <>
    <AccountRow icon="devices" title="Dispositivos com notificações" description="Gerencie onde o push do Corre Aqui é recebido." onClick={() => open ? setOpen(false) : execute()} />
    {open ? <div className="space-y-1 border-t border-slate-100 pb-2 pl-4 pr-2">
      {pending === 'list' ? <p role="status" className="py-2 text-sm text-slate-600">Carregando dispositivos…</p> : null}
      {error ? <p role="alert" className="py-2 text-sm text-rose-700">{error}</p> : null}
      {result?.length === 0 ? <p className="py-2 text-sm text-slate-600">Nenhum dispositivo com push ativo.</p> : null}
      {result?.map((device) => <div key={device.deviceId} className="flex items-center justify-between gap-2 border-b border-slate-100 py-1 last:border-0">
        <span className="min-w-0 text-sm text-slate-700">
          <strong className="block">{device.label}{device.deviceId === push.deviceId ? ' · Este dispositivo' : ''}</strong>
          {device.lastSeenAt > 0 ? <span className="text-xs">Registro em {new Date(device.lastSeenAt).toLocaleDateString('pt-BR')}</span> : null}
        </span>
        <button type="button" disabled={Boolean(pending)} onClick={() => execute(device.deviceId)}
          className="min-h-11 shrink-0 px-2 text-xs font-black text-blue-800 disabled:opacity-45">{pending === device.deviceId ? 'Desativando…' : 'Desativar push'}</button>
      </div>)}
    </div> : null}
  </>
}

export default function AccountSettings({ uid, account, hasWorkProfile, agendaOpen, region, city, push, onOpenDados, onOpenArea, onLogout, onDeleteAccount }) {
  const [open, setOpen] = useState('availability')
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState(null)
  const [canVibrate, setCanVibrate] = useState(false)
  const activityRef = useRef(false)
  const { feed, changeSound, changeChatEffects, previewSound } = useNotificationFeed(uid)
  const privacy = readAccountPrivacy(account || {})
  const notifications = readNotificationPreferences(account || {})
  const receivingWork = acceptsImmediateWork(account)

  useEffect(() => setCanVibrate(typeof navigator.vibrate === 'function' && 'serviceWorker' in navigator), [])

  async function save(setting, value) {
    if (!account || activityRef.current || auth.currentUser?.uid !== uid) return
    activityRef.current = true
    setPending(setting)
    setNotice(null)
    try {
      if (setting === 'sound' || setting === 'effects') {
        const saved = setting === 'sound' ? await changeSound(value, uid) : await changeChatEffects(uid, value)
        if (!saved) throw new Error('preference_write_failed')
      } else await saveAccountPreference(uid, setting, value)
      setNotice({ text: 'Preferência salva.' })
    } catch (error) {
      setNotice({ error: true, text: error.message === 'professional_profile_missing' ? 'Complete o perfil profissional antes de alterar a agenda.' : 'Não foi possível salvar a preferência. Tente novamente.' })
    } finally { activityRef.current = false; setPending('') }
  }

  const section = (name, title, icon) => ({ name, title, icon, open: open === name, flip: () => { setOpen(open === name ? '' : name); setNotice(null) } })
  const setting = (name) => ({ disabled: !account || Boolean(pending), onChange: (value) => save(name, value) })
  const soundSetting = (name) => ({ ...setting(name), disabled: !feed.preferences || Boolean(pending) })
  const pushBusy = push.saving || push.testing

  return <main className="mx-auto max-w-3xl px-3 py-2 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6">
    <SettingsSection {...section('availability', 'Disponibilidade', 'bolt')}>
      <div className="divide-y divide-slate-100">
        <PreferenceRow icon="bolt" title="Disponível para novos serviços" checked={receivingWork} {...setting('acceptNewServices')}
          description={receivingWork ? 'Você pode aceitar Corres e receber solicitações imediatas.' : 'Novos atendimentos imediatos pausados. A agenda e os atendimentos em andamento continuam.'} />
        {hasWorkProfile ? <PreferenceRow icon="calendar" title="Receber pedidos de agendamento" description="Controle somente as novas solicitações de horário." checked={agendaOpen} {...setting('agendaAberta')} /> : null}
        {hasWorkProfile ? <WorkAvailabilitySettings {...{ uid, city, region, onOpenArea }} disabled={!account} />
          : <AccountRow icon="pin" title="Região de atendimento" description="Complete o perfil profissional para definir horários e raio." onClick={onOpenArea} />}
      </div>
    </SettingsSection>

    <SettingsSection {...section('notifications', 'Notificações e sons', 'bell')}>
      <div className="divide-y divide-slate-100">
        {account && !allowsAccountNotifications(account) ? <AccountRow icon="bell" title="Retomar avisos da conta" description="Uma preferência anterior pausou o push e os sons."
          disabled={Boolean(pending)} onClick={() => save('resumeNotifications', true)} /> : null}
        <PreferenceRow icon="bell" title="Notificações push" description={push.permission === 'denied' ? 'Bloqueadas nas permissões do navegador.' : push.active ? 'Ativas neste aparelho.' : 'Desativadas neste aparelho.'}
          checked={push.active} disabled={pushBusy || (!push.active && (!push.canUse || push.permission === 'denied'))} onChange={push.toggle} />
        {push.active ? <AccountRow icon="bell" title={push.testing ? 'Enviando teste…' : 'Testar notificação'} onClick={push.test}
          disabled={!push.canUse || push.permission !== 'granted' || pushBusy} /> : null}
        {push.notice ? <p role="status" className="px-3 py-2 text-xs font-semibold text-slate-700">{push.notice}</p> : null}
        {options.map(([key, icon, title]) => <PreferenceRow key={key} {...{ icon, title }} checked={notifications[key]} {...setting(`notification:${key}`)} />)}
        <PreferenceRow icon="music" title="Som oficial Corre Sprint" description="Reproduz os avisos com o app aberto." checked={feed.preferences?.sound !== false} {...soundSetting('sound')} />
        <PreferenceRow icon="chat" title="Efeitos sonoros das conversas" description="Sons de envio e gravação de áudio." checked={feed.preferences?.chatEffects !== false} {...soundSetting('effects')} />
        {canVibrate ? <PreferenceRow icon="vibration" title="Vibração do push" description="Usa a vibração quando o navegador e o aparelho permitem." checked={account?.settings?.ui?.notificationVibrationEnabled !== false} {...setting('notificationVibrationEnabled')} /> : null}
        <AccountRow icon="play" title="Ouvir som" disabled={!feed.preferences || Boolean(pending)} onClick={async () => {
          setNotice(null)
          if (!await previewSound()) setNotice({ error: true, text: 'Não foi possível tocar o som. Tente novamente com o app aberto.' })
        }} />
      </div>
    </SettingsSection>

    <SettingsSection {...section('privacy', 'Localização e privacidade', 'shield')}>
      <div className="divide-y divide-slate-100">
        <LocationPermission />
        <AccountRow icon="pin" title="Localização no atendimento" description="A descoberta usa uma área aproximada. Os dados do local informado no pedido ficam restritos ao atendimento." />
        <PreferenceRow icon="eye" title="Aparecer na busca de profissionais" checked={privacy.profileVisible} {...setting('profileVisible')} />
        <PreferenceRow icon="eye" title="Mostrar presença online" description="Controla a exibição do status para outras pessoas." checked={privacy.showOnlineStatus} {...setting('showOnlineStatus')} />
        <PreferenceRow icon="phone" title="WhatsApp no perfil público" description="Exibe o número que você cadastrou para contato profissional." checked={privacy.allowPublicContact} {...setting('allowPublicContact')} />
        <PreferenceRow icon="phone" title="Telefone durante o atendimento" description="Permite contato com o outro participante do serviço ativo." checked={privacy.sharePhoneDuringActiveJob} {...setting('sharePhoneDuringActiveJob')} />
      </div>
    </SettingsSection>

    <SettingsSection {...section('account', 'Conta e segurança', 'user')}>
      <div className="divide-y divide-slate-100">
        <AccountRow icon="user" title="Dados pessoais" onClick={onOpenDados} />
        {push.v2 ? <RegisteredDevices uid={uid} push={push} /> : null}
        <AccountRow icon="trash" title="Solicitar exclusão da conta" onClick={onDeleteAccount} />
        <AccountRow icon="logout" title="Sair da conta" description="Encerra a sessão neste aparelho." onClick={onLogout} />
      </div>
    </SettingsSection>
    {pending || notice ? <p role={notice?.error ? 'alert' : 'status'} className={`sticky bottom-0 mt-2 rounded-lg px-3 py-2 text-xs font-semibold ${notice?.error ? 'bg-rose-50 text-rose-800' : 'bg-blue-50 text-blue-800'}`}>
      {pending ? 'Salvando preferência…' : notice.text}
    </p> : null}
  </main>
}

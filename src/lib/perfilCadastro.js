import { auth, database } from '@/lib/firebase'
import { ref, serverTimestamp, update } from './firebaseDebug'
import { resolveLegacyAccountState } from './legacyAccountState'

export function perfilMinimoCompleto(userData = {}) {
  const profile = userData.profile || {}
  const nome = String(profile.nome || userData.nome || '').trim()
  const cidade = String(profile.cidade || userData.cidade || '').trim()

  return Boolean(
    (profile.cadastroCompleto || profile.onboardingCompleto || userData.cadastroCompleto || userData.onboardingCompleto) &&
      nome.length >= 2 &&
      cidade.length >= 2
  )
}

export function perfilInicialFromAuth(userData = {}, authUser = null) {
  const profile = userData.profile || {}
  const accountState = resolveLegacyAccountState({ uid: authUser?.uid, sources: [userData] })

  return {
    nome: profile.nome || userData.nome || authUser?.displayName || '',
    cidade: profile.cidade || userData.cidade || '',
    avatarEmoji: profile.avatarEmoji || userData.avatarEmoji || '',
    fotoURL: profile.fotoURL || userData.fotoURL || profile.photoURL || userData.photoURL || authUser?.photoURL || '',
    whatsapp: profile.whatsapp || userData.profWhats || userData.whatsapp || '',
    bio: profile.bio || userData.bio || '',
    modoApp: accountState.isCorre || accountState.isProfissional ? 'corre' : 'cliente',
  }
}

function syncPerfilLocal({ uid, nome, modoApp }) {
  if (typeof window === 'undefined') return

  try {
    window.localStorage.setItem('meuId', uid)
    window.localStorage.setItem('meuNome', nome)
    window.localStorage.setItem('cadastroCompleto', 'true')
    window.localStorage.setItem(`cadastroCompleto:${uid}`, 'true')
    window.localStorage.setItem('modoApp', modoApp === 'corre' ? 'corre' : 'cliente')
  } catch {}
}

export async function salvarCadastroPerfil({ uid, authUser, form }) {
  const checkSession = () => {
    if (!uid || authUser?.uid !== uid || auth.currentUser !== authUser) {
      throw new Error('A conta ativa mudou. Abra novamente o cadastro na conta atual.')
    }
  }
  checkSession()

  const nome = String(form?.nome || authUser?.displayName || '').trim()
  const cidade = String(form?.cidade || '').trim()
  const fotoURL = String(form?.fotoURL || authUser?.photoURL || '').trim()
  const avatarEmoji = String(form?.avatarEmoji || '').trim()
  const whatsapp = String(form?.whatsapp || '').replace(/\D/g, '')
  const bio = String(form?.bio || '').trim()

  if (nome.length < 2) throw new Error('Digite seu nome.')
  if (cidade.length < 2) throw new Error('Digite sua cidade.')

  const identity = {
    nome,
    cidade,
    fotoURL: fotoURL || null,
    photoURL: fotoURL || null,
    avatar: fotoURL || avatarEmoji || '',
    avatarEmoji,
  }
  const profilePayload = {
    ...identity,
    email: authUser?.email || '',
    whatsapp,
    bio,
    cadastroCompleto: true,
    onboardingCompleto: true,
    atualizadoEm: serverTimestamp(),
  }

  await update(ref(database, `users/${uid}/profile`), profilePayload)

  checkSession()
  await update(ref(database, `users/${uid}`), {
    ...profilePayload,
    anonimo: !!authUser?.isAnonymous,
    perfilCompleto: true,
  })

  checkSession()
  await update(ref(database, `usuariosOnline/${uid}`), {
    ...identity,
    atualizadoEm: serverTimestamp(),
  })

  checkSession()
  syncPerfilLocal({ uid, nome, modoApp: form.modoApp })

  return { ...profilePayload, uid }
}

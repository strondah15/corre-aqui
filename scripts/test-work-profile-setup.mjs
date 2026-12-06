import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { get, ref, serverTimestamp, set, update } from 'firebase/database'

const source = new URL('../src/', import.meta.url)
const aliases = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.js', source).href, context)
    if (context.parentURL?.startsWith(source.href) && /^\.{1,2}\//.test(specifier) && !/\.(js|json)$/.test(specifier)) {
      return next(specifier + '.js', context)
    }
    return next(specifier, context)
  },
})
const { initialWorkSetup, workSetupError, workSetupSteps, workSetupUpdates, workSpecialtyRequiresQualification } =
  await import('../src/lib/workProfileSetup.js')
aliases.deregister()

const uid = 'work-profile-fixture'
const user = { uid, displayName: 'Conta sintética' }
const person = { nome: 'Pessoa de teste', cidade: 'Nova Iguaçu', settings: { work: { acceptNewServices: false } } }

function draft(account = person, publicProfile) {
  return {
    ...initialWorkSetup({ account, publicProfile, user }),
    consent: true,
    corre: { categoryIds: ['compras', 'entregas'], region: 'Baixada Fluminense' },
    profissional: { specialty: 'Técnico de informática', professionId: 'tecnico_informatica', categoryId: 'tecnologia',
      region: 'Rio de Janeiro', summary: 'Configuração de redes Wi-Fi.' },
  }
}

test('o cadastro usa os dados pessoais e percorre apenas as modalidades escolhidas', () => {
  const form = initialWorkSetup({ account: person, user })
  assert.equal(form.choice, '')
  assert.equal(form.name, person.nome)
  assert.equal(form.city, person.cidade)
  assert.equal(form.acceptsNew, false)
  assert.deepEqual(workSetupSteps('corre'), ['choice', 'corre'])
  assert.deepEqual(workSetupSteps('profissional'), ['choice', 'profissional'])
  assert.deepEqual(workSetupSteps('both'), ['choice', 'corre', 'profissional'])
  assert.deepEqual(workSetupSteps('both', 'profissional'), ['profissional'])
  assert.match(workSetupError(form, 'choice'), /como você quer atuar/)
  assert.match(workSetupError(form, 'corre'), /tipo de tarefa/)
  assert.match(workSetupError(form, 'profissional'), /especialidade/)
  assert.match(workSetupError({ ...draft(), consent: false }, 'corre', { needsConsent: true, last: true }), /Confirme/)
  assert.equal(workSpecialtyRequiresQualification({ specialty: 'Eletricista', categoryId: 'reparos' }), true)
})

test('cada modalidade gera somente seus campos em uma atualização para o mesmo UID', () => {
  const plan = (choice) => workSetupUpdates({ uid, user, account: person, form: { ...draft(), choice }, timestamp: 10 })
  const corre = plan('corre')
  assert.equal(corre.owner.isCorre, true)
  assert.equal(corre.owner.isProfissional, false)
  assert.equal(Object.hasOwn(corre.owner, 'profCategorias'), false)
  assert.equal(corre.updates['publicProfiles/' + uid + '/showOnlineStatus'], true)
  const professional = plan('profissional')
  assert.equal(professional.owner.isCorre, false)
  assert.equal(professional.owner.isProfissional, true)
  assert.equal(Object.hasOwn(professional.owner, 'correCategorias'), false)
  const both = plan('both')
  assert.equal(both.updates['publicProfiles/' + uid + '/profileType'], 'both')
  assert.equal(both.owner.profRegiao, 'Rio de Janeiro')
  assert.equal(both.owner.correRegiao, 'Baixada Fluminense')
  assert.equal(Object.keys(both.updates).some((path) => /patente|rating|portfolio|subscriptions|statusProfissional|agendaAberta|acceptNewServices/.test(path)), false)
  assert.throws(() => workSetupUpdates({
    uid, user, account: person, form: draft(), publicProfile: { profileStatus: 'suspended' }, timestamp: 10,
  }), /indisponível/)
  const hiddenAccount = { ...person, privacy: { profileVisible: false, profileVisibilityExplicit: true, showOnlineStatus: false } }
  const hidden = workSetupUpdates({ uid, user, account: hiddenAccount, form: { ...draft(hiddenAccount), choice: 'corre' }, timestamp: 10 })
  assert.equal(hidden.visible, false)
  assert.equal(hidden.updates['publicProfiles/' + uid + '/profileVisibilityExplicit'], true)
  assert.equal(hidden.updates['publicProfiles/' + uid + '/showOnlineStatus'], false)
})

test('adicionar modalidade preserva dados existentes, visibilidade e preferências da outra', () => {
  const account = { ...person, isCorre: true, patenteCorre: 3, correCategorias: ['entregas'] }
  const visibleProfile = { uid, isCorre: true, profileType: 'corre', createdAt: 1,
    profileVisible: false, profileStatus: 'paused', correCategorias: ['entregas'], correRegiao: 'Centro', perfilVerificado: true }
  const result = workSetupUpdates({
    uid, user, account, publicProfile: visibleProfile, form: draft(account, visibleProfile),
    additionalMode: 'profissional', timestamp: 20,
  })
  assert.equal(result.visible, false)
  assert.equal(result.owner.workProfileType, 'both')
  assert.equal(result.owner.isCorre, true)
  assert.equal(result.owner.isProfissional, true)
  assert.equal(Object.hasOwn(result.owner, 'correCategorias'), false)
  assert.equal(Object.keys(result.updates).some((path) => /profileStatus|profileVisible|perfilVerificado|createdAt|patenteCorre|acceptNewServices/.test(path)), false)
  const manualAvailability = workSetupUpdates({
    uid, user, account, publicProfile: visibleProfile, form: { ...draft(account), availabilityChanged: true, acceptsNew: true },
    additionalMode: 'profissional', timestamp: 20,
  })
  assert.equal(manualAvailability.updates['users/' + uid + '/settings/work/acceptNewServices'], true)
})

const emulator = /^(?:127\.0\.0\.1|localhost):(\d+)$/.exec(process.env.FIREBASE_DATABASE_EMULATOR_HOST || '')
test('Emulator confirma cadastro atômico, segunda modalidade, repetição e isolamento', { skip: !emulator }, async () => {
  const projectId = 'demo-corre-aqui-work-profile'
  const environment = await initializeTestEnvironment({
    projectId,
    database: { host: '127.0.0.1', port: Number(emulator[1]), rules: await readFile(new URL('../database.rules.json', import.meta.url), 'utf8') },
  })
  try {
    const owner = environment.authenticatedContext(uid).database()
    const foreign = environment.authenticatedContext('other-work-fixture').database()
    const accountPath = 'users/' + uid
    const publicPath = 'publicProfiles/' + uid
    const original = { ...person, patenteCorre: 3, subscriptions: { client: { status: 'active' } }, portfolioSchemaVersion: 2,
      profile: { nome: person.nome, cidade: person.cidade, correDisponibilidade: 'Fins de semana' } }
    await environment.withSecurityRulesDisabled(async (context) => {
      await set(ref(context.database(), accountPath), original)
    })

    const create = workSetupUpdates({
      uid, user, account: original, form: { ...draft(original), choice: 'corre' }, timestamp: serverTimestamp(),
    })
    await assertFails(update(ref(foreign), create.updates))
    assert.equal((await get(ref(owner, publicPath))).exists(), false)
    assert.equal((await get(ref(owner, accountPath + '/isCorre'))).exists(), false)
    await assertSucceeds(update(ref(owner), create.updates))
    const corre = (await get(ref(owner, publicPath))).val()
    const accountAfter = (await get(ref(owner, accountPath))).val()
    assert.equal(corre.profileType, 'corre')
    assert.deepEqual(corre.correCategorias, ['compras', 'entregas'])
    const add = workSetupUpdates({
      uid, user, account: accountAfter, publicProfile: corre, form: draft(accountAfter, corre),
      additionalMode: 'profissional', timestamp: serverTimestamp(),
    })
    await assertSucceeds(update(ref(owner), add.updates))
    await assertSucceeds(update(ref(owner), add.updates))
    const both = (await get(ref(owner, publicPath))).val()
    const stored = (await get(ref(owner, accountPath))).val()
    assert.equal(both.createdAt, corre.createdAt)
    assert.equal(both.profileType, 'both')
    assert.deepEqual(both.correCategorias, corre.correCategorias)
    assert.equal(both.correRegiao, corre.correRegiao)
    assert.equal(both.profTitulo, 'Técnico de informática')
    assert.equal(stored.profile.isCorre, true)
    assert.equal(stored.profile.isProfissional, true)
    assert.equal(stored.profile.correDisponibilidade, original.profile.correDisponibilidade)
    for (const field of ['patenteCorre', 'subscriptions', 'portfolioSchemaVersion', 'settings']) assert.deepEqual(stored[field], original[field])
    await assertFails(update(ref(owner), { ...add.updates, [publicPath + '/perfilVerificado']: true }))
    assert.equal((await get(ref(owner, publicPath + '/perfilVerificado'))).exists(), false)

    for (const [choice, expectedType] of [['profissional', 'professional'], ['both', 'both']]) {
      const newUid = uid + '-' + choice
      const newUser = { ...user, uid: newUid }
      const newOwner = environment.authenticatedContext(newUid).database()
      const setup = workSetupUpdates({ uid: newUid, user: newUser, form: { ...draft(), choice }, timestamp: serverTimestamp() })
      await assertSucceeds(update(ref(newOwner), setup.updates))
      const publicSetup = (await get(ref(newOwner, 'publicProfiles/' + newUid))).val()
      assert.equal(publicSetup.profileType, expectedType)
      assert.equal(publicSetup.isCorre, choice === 'both')
      assert.equal(publicSetup.isProfissional, true)
      assert.equal(publicSetup.profTitulo, 'Técnico de informática')
    }
  } finally {
    await environment.cleanup()
  }
})

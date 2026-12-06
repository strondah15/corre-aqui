"use client";

import { WORK_MODALITIES } from "@/lib/workModalities";
import { WORK_MODALITY_TONES } from "./WorkModalityBadge";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ref, get, onValue, update, set, runTransaction, serverTimestamp } from '@/lib/firebaseDebug';
import { auth, database } from "@/lib/firebase";
import { uploadProfilePhotoToImgBB } from "@/lib/imgbbClient";
import {
  getPortfolioReadErrorMessage,
  resolveUserPortfolioMap,
  sanitizePortfolioErrorCode,
  withoutPortfolioFields,
} from "@/lib/portfolioPersistence";
import {
  ativarPushNotifications,
  consultarEstadoPushNotifications,
  desativarPushNotifications,
  getPushCapabilities,
  removerPushTokenDoDispositivo,
  testarPushNotification,
} from "@/lib/pushNotifications";
import { getPushTestReadiness } from "@/lib/pushNotificationPolicy";
import dynamic from "next/dynamic";
import { motion } from "framer-motion";
import ProfessionalReputationSummary from "./ProfessionalReputationSummary";
import { getCategoryById } from "@/constants/categories";
import { openAssistantHelpCenter, startClientTutorial, startWorkerTutorial } from "@/components/tutorial/TutorialProvider";
import { normalizeProfileStatus, projectPublicProfileForWrite, safePublicImageUrl } from "@/lib/publicWorkProfile";
import { logoutFirebaseSession } from "@/lib/sessionLogout";
import { ListPanelSkeleton } from "@/components/LoadingSkeletons";
import { AccountHeader, AccountIcon, AccountRow, AccountSwitch } from "@/components/AccountNavigation";
import AccountSettings from "@/components/AccountSettings";
import { AccountFavorites, AccountHelp, AccountReviews, SupportRequestForm } from "@/components/AccountScreens";
import { DEFAULT_ACCOUNT_PRIVACY, readAccountPrivacy } from "@/lib/accountPreferences";
import ProfessionalPortfolioSection from "@/components/ProfessionalPortfolioSection";
const SubscriptionStatusCard = dynamic(() => import("@/components/SubscriptionStatusCard"), {
  ssr: false,
});
const ServicePointMap = dynamic(() => import("./ServicePointMap"), { ssr: false });

const defaultPrivacy = DEFAULT_ACCOUNT_PRIVACY;

const blockedPublicProfileStatuses = new Set([
  "blocked",
  "bloqueado",
  "suspended",
  "suspenso",
  "deleted",
  "deletado",
  "removed",
  "removido",
]);

const initialProfile = {
  createdAt: null,
  nome: "",
  cidade: "",
  bairro: "",
  telefone: "",
  email: "",
  dataNascimento: "",
  fotoURL: "",
  avatarEmoji: "",
  bio: "",
  visivel: true,
  notificacoes: true,
  isCorre: true,
  correTitulo: "",
  correBio: "",
  correTransporte: "",
  correRegiao: "",
  correDisponibilidade: "",
  correExperiencia: "",
  isProfissional: false,
  titulo: "",
  descricao: "",
  whatsapp: "",
  preco: "",
  profRegiao: "",
  profExperiencia: "",
  profPortfolio: [],
  statusProfissional: "disponivel",
  ocupadoAte: "",
  agendaAberta: true,
  privacy: defaultPrivacy,
};

function Field({ label, children, hint }) {
  return (
    <label className="block">
      <div className="mb-1 text-[10px] font-black uppercase tracking-wide text-slate-500 md:mb-1.5 md:text-xs">
        {label}
      </div>
      {children}
      {hint ? (
        <div className="mt-1 text-[11px] font-semibold text-slate-500">{hint}</div>
      ) : null}
    </label>
  );
}

function MiniSwitch({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={[
        "relative h-7 w-12 shrink-0 rounded-full border p-0.5 transition active:scale-[0.96]",
        checked ? "border-blue-600 bg-blue-600" : "border-slate-200 bg-slate-200",
      ].join(" ")}
    >
      <span
        className={[
          "block h-6 w-6 rounded-full bg-white transition",
          checked ? "translate-x-5" : "translate-x-0",
        ].join(" ")}
      />
    </button>
  );
}

function WorkModeIcon({ type }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2.2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  };
  const icons = {
    corre: (
      <>
        <circle {...common} cx="7" cy="16" r="2.2" />
        <circle {...common} cx="17" cy="16" r="2.2" />
        <path {...common} d="M9 16h4l2-6h2" />
        <path {...common} d="M7 16l3.5-6H14l3 6" />
        <path {...common} d="M11 7h3" />
      </>
    ),
    profissional: (
      <>
        <path {...common} d="M8 8V6.5A2.5 2.5 0 0 1 10.5 4h3A2.5 2.5 0 0 1 16 6.5V8" />
        <path {...common} d="M4.5 8h15v10.5A1.5 1.5 0 0 1 18 20H6a1.5 1.5 0 0 1-1.5-1.5V8Z" />
        <path {...common} d="M4.5 13h15" />
        <path {...common} d="M10 13v2h4v-2" />
      </>
    ),
    ambos: (
      <>
        <circle {...common} cx="8" cy="9" r="3" />
        <circle {...common} cx="16" cy="15" r="3" />
        <path {...common} d="M10.2 11.2 13.8 13.8" />
        <path {...common} d="M5 18c.8-2 2.2-3 4-3" />
        <path {...common} d="M15 6c1.8 0 3.2 1 4 3" />
      </>
    ),
    check: <path {...common} d="M5 12.5 9.5 17 19 7" />,
  };

  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      {icons[type] || icons.profissional}
    </svg>
  );
}

function inputClass(extra = "") {
  return [
    "w-full rounded-xl md:rounded-2xl bg-white border border-slate-200",
    "px-3 py-2.5 md:px-4 md:py-3 text-sm md:text-base text-slate-950 placeholder:text-slate-400",
    "outline-none focus:ring-2 focus:ring-blue-500/35 focus:border-blue-400/50",
    "shadow-sm transition",
    extra,
  ].join(" ");
}

function createEmptyAddressDraft() {
  return {
    nomeLocal: "",
    cep: "",
    rua: "",
    numero: "",
    complemento: "",
    bairro: "",
    cidade: "",
    referencia: "",
    lat: null,
    lng: null,
  };
}

function normalizeAddresses(raw = {}) {
  if (!raw || typeof raw !== "object") return [];
  return Object.entries(raw)
    .map(([id, value]) => ({
      id,
      ...(value && typeof value === "object" ? value : {}),
    }))
    .sort((a, b) => Number(b.updatedAt || b.criadoEm || 0) - Number(a.updatedAt || a.criadoEm || 0));
}

function addressLine(address = {}) {
  const ruaNumero = [address.rua, address.numero].filter(Boolean).join(", ");
  return [ruaNumero, address.bairro, address.cidade].filter(Boolean).join(" · ") || "Endereco sem detalhes";
}

const PHOTO_SOURCE_MAX_BYTES = 8 * 1024 * 1024;

function isFotoValor(v) {
  const s = String(v || "").trim();
  return /^(https?:\/\/|data:image\/|blob:|\/)/i.test(s);
}

function normalizePublicWhatsapp(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? digits : "";
}

function pickFoto(...vals) {
  return vals.map((v) => String(v || "").trim()).find(isFotoValor) || "";
}

function normalizePortfolioFotos(data = {}) {
  const raw = [
    ...(Array.isArray(data.fotos) ? data.fotos : []),
    ...(Array.isArray(data.photos) ? data.photos : []),
    ...(Array.isArray(data.imagens) ? data.imagens : []),
    data.fotoURL,
    data.imageURL,
    data.imagemURL,
    data.photoURL,
  ];

  return Array.from(new Set(raw.map((foto) => String(foto || "").trim()).filter(isFotoValor))).slice(0, 5);
}

function normalizePortfolio(value) {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? Object.values(value)
      : [];

  return list
    .map((item, index) => {
      const data = item && typeof item === "object" ? item : {};
      const fotos = normalizePortfolioFotos(data);
      const categoriaId = String(data.categoriaId || data.categoryId || "").trim();
      const categoriaMeta = getCategoryById(categoriaId);
      const categoriaNome = String(data.categoriaNome || data.categoryName || data.categoria || data.category || categoriaMeta?.label || "").trim();
      const nome = String(data.nome || data.titulo || data.title || "").trim();
      const preco = String(data.preco || data.valor || data.price || "").trim();
      const faixaPreco = String(data.faixaPreco || data.valor || data.priceRange || preco || "").trim();
      return {
        id: String(data.id || data.key || `portfolio_${index}`),
        nome,
        titulo: nome,
        categoriaId,
        categoriaNome,
        descricao: String(data.descricao || data.description || "").trim(),
        preco,
        faixaPreco,
        valor: faixaPreco || preco,
        categoria: categoriaNome,
        tempoMedio: String(data.tempoMedio || data.tempo || data.duration || "").trim(),
        regiao: String(data.regiao || data.regiaoAtendimento || data.region || "").trim(),
        atendeDomicilio: data.atendeDomicilio ?? data.domicilio ?? true,
        urgente: data.urgente ?? data.urgent ?? false,
        ativo: data.ativo ?? data.active ?? true,
        fotoURL: fotos[0] || "",
        fotos,
        fotoImgBbId: String(data.fotoImgBbId || data.imageId || "").trim(),
        createdAt: data.createdAt || data.criadoEm || null,
        updatedAt: data.updatedAt || data.atualizadoEm || null,
      };
    })
    .filter((item) => item.nome || item.descricao || item.valor || item.categoria || item.fotos.length)
    .slice(0, 12);
}

function profileToPublicProfile(profile = {}, uid = "", fotoPrincipal = "", privacySettings = defaultPrivacy) {
  const corre = {
    ativo: !!profile.isCorre,
    titulo: profile.correTitulo || "Corre rapido",
    bio: profile.correBio || profile.bio || "",
    transporte: profile.correTransporte || "",
    regiao: profile.correRegiao || profile.cidade || "",
    disponibilidade: profile.correDisponibilidade || "",
    experiencia: profile.correExperiencia || "",
  };
  const profissional = {
    ativo: !!profile.isProfissional,
    titulo: profile.titulo || "",
    descricao: profile.descricao || "",
    preco: profile.preco || "",
    whatsapp: profile.whatsapp || "",
    regiao: profile.profRegiao || profile.cidade || "",
    experiencia: profile.profExperiencia || "",
    statusProfissional: profile.statusProfissional || "disponivel",
    ocupadoAte: profile.ocupadoAte || "",
    agendaAberta: profile.agendaAberta !== false,
  };
  const publicWhatsapp = privacySettings.allowPublicContact === true ? normalizePublicWhatsapp(profissional.whatsapp) : "";
  const publicPhoto = safePublicImageUrl(fotoPrincipal);
  const publicProfissional = { ...profissional };
  delete publicProfissional.whatsapp;
  if (publicWhatsapp) publicProfissional.whatsapp = publicWhatsapp;
  const correCategorias = Array.isArray(profile.correCategorias) ? profile.correCategorias : [];
  const profCategorias = Array.isArray(profile.profCategorias) ? profile.profCategorias : [];
  const primaryCategoryId =
    profile.primaryCategoryId ||
    profile.categoriaId ||
    (profile.isProfissional ? profCategorias[0] : correCategorias[0]) ||
    correCategorias[0] ||
    profCategorias[0] ||
    "";

  return {
    uid,
    id: uid,
    nome: String(profile.nome || "").trim(),
    fotoURL: publicPhoto || null,
    photoURL: publicPhoto || null,
    avatar: publicPhoto || String(profile.avatarEmoji || "").trim().slice(0, 32),
    avatarEmoji: String(profile.avatarEmoji || "").trim().slice(0, 32),
    cidade: profile.cidade || "",
    bio: profile.bio || "",
    visivel: profile.visivel !== false,
    visibility: privacySettings.profileVisible !== false ? "public" : "private",
    profileStatus: privacySettings.profileVisible !== false ? "active" : "paused",
    profileVisible: privacySettings.profileVisible !== false,
    profileVisibilityExplicit: privacySettings.profileVisibilityExplicit === true,
    showOnlineStatus: privacySettings.showOnlineStatus !== false,
    allowPublicContact: privacySettings.allowPublicContact === true,
    isCorre: !!profile.isCorre,
    isProfissional: !!profile.isProfissional,
    primaryCategoryId,
    categoriaId: primaryCategoryId,
    correCategorias,
    profCategorias,
    correTitulo: corre.titulo,
    correResumo: corre.bio,
    correRegiao: corre.regiao,
    correTransporte: corre.transporte,
    profResumo: profissional.descricao || profissional.titulo,
    profCidadeAtende: profissional.regiao,
    profPrecoBase: profissional.preco,
    profWhats: publicWhatsapp || null,
    profExperiencia: profissional.experiencia,
    corre,
    profissional: publicProfissional,
    createdAt: profile.createdAt || profile.criadoEm || null,
    statusProfissional: profile.statusProfissional || "disponivel",
    ocupadoAte: profissional.ocupadoAte,
    agendaAberta: profile.agendaAberta !== false,
    updatedAt: serverTimestamp(),
    atualizadoEm: serverTimestamp(),
  };
}

function promiseComTimeout(promise, ms, message = "tempo_esgotado") {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise
      .then(resolve)
      .catch(reject)
      .finally(() => window.clearTimeout(timer));
  });
}

export default function PerfilDrawer(props) {
  return props.open && props.uid ? <AccountDrawer key={props.uid} {...props} /> : null;
}

function AccountDrawer({ open, suspended, onClose, uid, initialTab = "config", initialProfSection = "", onPickFavorite, professionalStats }) {
  const router = useRouter();
  const [tab, setTab] = useState("config");
  const [profSection, setProfSection] = useState("");
  const [professionalProfileStep, setProfessionalProfileStep] = useState("choice");

  const [profile, setProfile] = useState(initialProfile);
  const [account, setAccount] = useState(null);
  const [publicWorkProfile, setPublicWorkProfile] = useState({ loaded: false, value: null });
  const [returnTab, setReturnTab] = useState("");
  const profileLoadedRef = useRef(false);
  const [portfolioReadStatus, setPortfolioReadStatus] = useState({ uid: "", loaded: false, error: "" });
  const [addresses, setAddresses] = useState([]);
  const [addressesStatus, setAddressesStatus] = useState({ uid: "", loaded: false, error: "" });
  const [addressDraft, setAddressDraft] = useState(createEmptyAddressDraft);
  const [addressEditingId, setAddressEditingId] = useState("");
  const [addressSaving, setAddressSaving] = useState(false);
  const [addressAviso, setAddressAviso] = useState("");
  const [addressMapOpen, setAddressMapOpen] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [salvo, setSalvo] = useState(false);
  const [profileSaveError, setProfileSaveError] = useState("");
  const profileSaveInFlight = useRef(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [photoSuccess, setPhotoSuccess] = useState("");
  const fotoSalvando = uploadingPhoto;
  const fotoAviso = photoError || photoSuccess;
  const [pushInfo, setPushInfo] = useState({
    supported: false,
    permission: "default",
    reason: "Verificando push...",
  });
  const [vapidConfigured, setVapidConfigured] = useState(false);
  const [pushSalvando, setPushSalvando] = useState(false);
  const [pushTestando, setPushTestando] = useState(false);
  const [pushAviso, setPushAviso] = useState("");
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [logoutSubmitting, setLogoutSubmitting] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const drawerScrollRef = useRef(null);
  const logoutCancelButtonRef = useRef(null);

  const userBasePath = useMemo(() => (uid ? `users/${uid}` : ""), [uid]);
  useEffect(() => { if (drawerScrollRef.current) drawerScrollRef.current.scrollTop = 0; }, [tab, profSection]);

  const currentAddressesStatus = addressesStatus.uid === String(uid || "")
    ? addressesStatus
    : { uid: String(uid || ""), loaded: false, error: "" };
  const currentPortfolioReadStatus = portfolioReadStatus.uid === String(uid || "")
    ? portfolioReadStatus
    : { uid: String(uid || ""), loaded: false, error: "" };

  useEffect(() => {
    if (!open) return;
    const requested = initialTab === "profissional" && ["config", "ajuda"].includes(initialProfSection) ? initialProfSection : initialTab;
    const known = ["config", "dados", "enderecos", "profissional", "corre", "ajuda", "assinaturas", "favoritos", "avaliacoesCliente"];
    setTab(known.includes(requested) ? requested : "config");
    setProfSection(requested === "profissional" ? initialProfSection || "perfilProfissional" : "");
    setReturnTab("");
    setProfessionalProfileStep("choice");
    setAddressAviso("");
    setLogoutConfirmOpen(false);
    setLogoutSubmitting(false);
    setLogoutError("");
  }, [open, initialTab, initialProfSection, uid]);

  useEffect(() => {
    if (!logoutConfirmOpen) return undefined;
    logoutCancelButtonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !logoutSubmitting) setLogoutConfirmOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [logoutConfirmOpen, logoutSubmitting]);

  useEffect(() => {
    const user = auth.currentUser;
    if (!open || !uid || user?.uid !== uid) return;
    let active = true;
    const current = () => active && auth.currentUser === user;
    const off = onValue(ref(database, userBasePath), (snap) => {
      if (!current()) return;
      const data = snap.val() || {};
      const details = data.profile || {};
      const corre = details.corre || data.corre || {};
      const professional = details.profissional || data.profissional || {};
      const portfolio = normalizePortfolio(resolveUserPortfolioMap(data));
      const privacy = readAccountPrivacy(data);
      setAccount(data);
      setPortfolioReadStatus({ uid, loaded: true, error: "" });
      if (profileLoadedRef.current) {
        setProfile((previous) => ({ ...previous, profPortfolio: portfolio, privacy }));
        return;
      }
      profileLoadedRef.current = true;
      const photo = pickFoto(details.fotoURL, data.fotoURL, details.avatar, data.avatar, details.photoURL, data.photoURL);
      const avatarEmoji = details.avatarEmoji || data.avatarEmoji || (!isFotoValor(details.avatar) ? details.avatar : "") || (!isFotoValor(data.avatar) ? data.avatar : "") || "";
      const savedProfile = withoutPortfolioFields(details);
      delete savedProfile.aparencia;
      setProfile({
        ...initialProfile, ...savedProfile,
        createdAt: data.createdAt || data.criadoEm || details.createdAt || details.criadoEm || null,
        nome: details.nome || data.nome || user.displayName || "",
        cidade: details.cidade || data.cidade || "",
        bairro: details.bairro || data.bairro || "",
        telefone: details.telefone || data.telefone || details.phone || data.phone || "",
        email: details.email || data.email || user.email || "",
        dataNascimento: details.dataNascimento || data.dataNascimento || "",
        bio: details.bio || data.bio || "",
        fotoURL: photo, photoURL: photo, avatar: photo || avatarEmoji, avatarEmoji,
        visivel: data.visivel ?? details.visivel ?? true,
        notificacoes: data.notificacoes ?? details.notificacoes ?? true,
        pushNotifications: details.pushNotifications || data.pushNotifications || {},
        isCorre: details.isCorre ?? data.isCorre ?? corre.ativo ?? true,
        isProfissional: details.isProfissional ?? data.isProfissional ?? professional.ativo ?? false,
        correTitulo: details.correTitulo || corre.titulo || "",
        correBio: details.correBio || corre.bio || "",
        correTransporte: details.correTransporte || corre.transporte || "",
        correRegiao: details.correRegiao || corre.regiao || "",
        correDisponibilidade: details.correDisponibilidade || corre.disponibilidade || "",
        correExperiencia: details.correExperiencia || corre.experiencia || "",
        titulo: details.titulo || professional.titulo || "",
        descricao: details.descricao || professional.descricao || "",
        whatsapp: details.whatsapp || professional.whatsapp || "",
        preco: details.preco || professional.preco || "",
        profRegiao: details.profRegiao || professional.regiao || "",
        profExperiencia: details.profExperiencia || professional.experiencia || "",
        statusProfissional: details.statusProfissional || data.statusProfissional || professional.statusProfissional || "disponivel",
        ocupadoAte: details.ocupadoAte || data.ocupadoAte || professional.ocupadoAte || "",
        agendaAberta: details.agendaAberta ?? data.agendaAberta ?? professional.agendaAberta ?? true,
        privacy, profPortfolio: portfolio,
      });
    }, (error) => {
      if (current()) { setAccount(null); setPortfolioReadStatus({ uid, loaded: false, error: getPortfolioReadErrorMessage(error) }); }
    });
    return () => { active = false; off(); };
  }, [open, uid, userBasePath]);
  useEffect(() => {
    if (!open || !uid || tab !== "enderecos") {
      setAddresses([]);
      setAddressesStatus({ uid: "", loaded: false, error: "" });
      return undefined;
    }

    const effectUid = String(uid);
    setAddressesStatus({ uid: effectUid, loaded: false, error: "" });
    const addressesRef = ref(database, `enderecos/${uid}`);
    return onValue(addressesRef, (snap) => {
      setAddresses(normalizeAddresses(snap.val() || {}));
      setAddressesStatus({ uid: effectUid, loaded: true, error: "" });
    }, () => {
      setAddresses([]);
      setAddressesStatus({ uid: effectUid, loaded: true, error: "Não foi possível carregar os endereços agora." });
    });
  }, [open, uid, tab]);

  useEffect(() => {
    if (!open || !uid || !["profissional", "config"].includes(tab)) return;
    const user = auth.currentUser;
    if (user?.uid !== uid) return;
    let active = true;
    const off = onValue(ref(database, "publicProfiles/" + uid), (snapshot) => {
      if (active && auth.currentUser === user) setPublicWorkProfile({ loaded: true, value: snapshot.val() });
    }, () => {
      if (active && auth.currentUser === user) setPublicWorkProfile({ loaded: true, value: null, error: true });
    });
    return () => { active = false; off(); };
  }, [open, uid, tab]);
  useEffect(() => {
    if (!open || tab !== "config") return;
    let active = true;

    async function carregarPushConfig() {
      const suportaServiceWorker = typeof navigator !== "undefined" && "serviceWorker" in navigator;

      try {
        const capabilities = await getPushCapabilities();
        if (!active) return;
        setVapidConfigured(capabilities.vapidConfigured === true);

        const notificationsV2Enabled = capabilities.notificationsV2Enabled === true;
        let deviceState = null;
        if (notificationsV2Enabled && uid) {
          try {
            deviceState = await consultarEstadoPushNotifications(uid);
          } catch (error) {
            if (active) setPushAviso(error?.message || "Não foi possível consultar este dispositivo agora.");
          }
        }

        if (!active) return;
        setPushInfo((current) => ({
          ...current,
          ...capabilities,
          notificationsV2Enabled,
          deviceRegistered: deviceState ? deviceState.registered === true : current.deviceRegistered,
          deviceId: deviceState?.deviceId || "",
          serviceWorkerAvailable: suportaServiceWorker,
        }));
        if (deviceState) {
          setProfile((current) => ({
            ...current,
            pushNotifications: {
              ...(current.pushNotifications || {}),
              enabled: deviceState.registered === true,
              registry: deviceState.registry,
            },
          }));
        }
      } catch (error) {
        if (!active) return;
        setVapidConfigured(false);
        setPushInfo({
          supported: false,
          permission: typeof Notification !== "undefined" ? Notification.permission : "unsupported",
          reason: error?.message || "Nao foi possivel carregar a configuracao de notificacoes.",
          serviceWorkerAvailable: suportaServiceWorker,
        });
      }
    }

    carregarPushConfig();

    return () => {
      active = false;
    };
  }, [open, uid, tab]);

  async function ativarPush() {
    if (!uid || pushSalvando) return;

    try {
      setPushSalvando(true);
      setPushAviso("Abrindo permissão do navegador...");
      const result = await ativarPushNotifications(uid);
      setProfile((p) => ({
        ...p,
        notificacoes: true,
        pushNotifications: {
          enabled: true,
          permission: result.permission,
          tokenKey: result.tokenKey,
        },
      }));
      setPushInfo((p) => ({
        ...p,
        supported: true,
        permission: result.permission,
        deviceRegistered: result.registered === true || p.notificationsV2Enabled !== true,
        deviceId: result.tokenKey || "",
      }));
      setPushAviso("Notificações ativadas neste aparelho.");
    } catch (error) {
      setPushAviso(error?.message || "Não consegui ativar notificações agora.");
      const info = await getPushCapabilities().catch(() => null);
      if (info) setPushInfo((current) => ({ ...current, ...info }));
    } finally {
      setPushSalvando(false);
    }
  }

  async function desativarPush() {
    if (!uid || pushSalvando) return false;

    try {
      setPushSalvando(true);
      await desativarPushNotifications(uid);
      setProfile((p) => ({
        ...p,
        ...(pushInfo.notificationsV2Enabled ? {} : { notificacoes: false }),
        pushNotifications: {
          ...(p.pushNotifications || {}),
          enabled: false,
        },
      }));
      setPushInfo((p) => ({ ...p, deviceRegistered: false, deviceId: "" }));
      setPushAviso("Notificações desativadas neste aparelho.");
      return true;
    } catch (error) {
      setPushAviso(error?.message || "Não consegui desativar notificações agora.");
      return false;
    } finally {
      setPushSalvando(false);
    }
  }

  async function testarPush() {
    if (!uid || pushTestando) return;

    const readiness = getPushTestReadiness({
      uid,
      authenticatedUid: auth.currentUser?.uid,
      supported: pushCanUse,
      permission: pushInfo.permission,
      pushEnabled: pushAtivo,
    });
    if (!readiness.allowed) {
      setPushAviso(readiness.message);
      return;
    }

    try {
      setPushTestando(true);
      setPushAviso("Enviando teste...");
      await testarPushNotification(uid);
      setPushAviso("Notificação de teste enviada.");
    } catch (error) {
      const info = await getPushCapabilities().catch(() => null);
      if (info) setPushInfo((current) => ({ ...current, ...info }));
      const permissionDenied =
        typeof Notification !== "undefined" &&
        (Notification.permission === "denied" || /bloquead|negad|permiss/i.test(String(error?.message || "")));
      setPushAviso(permissionDenied ? "Permissão bloqueada no navegador." : error?.message || "Não consegui enviar o teste agora.");
    } finally {
      setPushTestando(false);
    }
  }

  async function sairDaConta() {
    if (logoutSubmitting) return;

    try {
      setLogoutSubmitting(true);
      setLogoutError("");
      await logoutFirebaseSession({
        auth,
        database,
        uid,
        removePushToken: removerPushTokenDoDispositivo,
      });
      setLogoutConfirmOpen(false);
      setProfile(initialProfile);
      setAddresses([]);
      onClose?.();
      router.replace("/login");
      router.refresh();
    } catch (error) {
      setLogoutError(error?.message || "Nao foi possivel sair agora. Tente novamente.");
    } finally {
      setLogoutSubmitting(false);
    }
  }

  function iniciarTutorialManual(tipo) {
    onClose?.();
    window.setTimeout(() => {
      if (tipo === "trabalhar") {
        startWorkerTutorial();
        return;
      }

      startClientTutorial();
    }, 180);
  }

  async function handleProfilePhotoUpload(file) {
    const currentUser = auth.currentUser;
    const currentUid = currentUser?.uid || "";
    const fotoAnterior = pickFoto(profile.fotoURL, profile.photoURL, profile.avatar);
    const avatarAnterior = profile.avatar || profile.avatarEmoji || "";
    let previewUrl = "";

    setPhotoError("");
    setPhotoSuccess("");

    if (!currentUid) {
      setPhotoError("Entre novamente para salvar a foto.");
      return;
    }

    if (uid && currentUid !== uid) {
      setPhotoError("Sessao diferente do perfil aberto. Entre novamente.");
      return;
    }

    if (!file?.type?.startsWith("image/")) {
      setPhotoError("Escolha um arquivo de imagem.");
      return;
    }

    if (file.size > PHOTO_SOURCE_MAX_BYTES) {
      setPhotoError("Escolha uma imagem de ate 8 MB. O app comprime antes de enviar.");
      return;
    }

    try {
      setUploadingPhoto(true);
      setPhotoSuccess("Enviando foto... 0%");

      previewUrl = URL.createObjectURL(file);
      setProfile((p) => ({
        ...p,
        fotoURL: previewUrl,
        photoURL: previewUrl,
        avatar: previewUrl,
      }));

      const idToken = await currentUser.getIdToken(true);

      const uploaded = await promiseComTimeout(
        uploadProfilePhotoToImgBB(file, {
          uid: currentUid,
          idToken,
          onProgress: (progress) => setPhotoSuccess(`Enviando foto... ${progress}%`),
        }),
        30000,
        "foto_upload_timeout",
      );
      const fotoURL = uploaded.url;

      setPhotoSuccess("Salvando foto... 90%");

      await promiseComTimeout(
        update(ref(database, `users/${currentUid}`), {
          fotoURL,
          fotoAtualizadaEm: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        10000,
        "foto_db_timeout",
      );

      setProfile((p) => ({
        ...p,
        fotoURL,
        photoURL: fotoURL,
        avatar: fotoURL,
        fotoImgBbId: uploaded.imageId || "",
        fotoStorage: "imgbb",
      }));

      try {
        window.localStorage.setItem("fotoURL", fotoURL);
      } catch {}

      setPhotoSuccess("Foto salva. 100%");
      setSalvo(true);
      window.setTimeout(() => setPhotoSuccess(""), 2500);
      window.setTimeout(() => setSalvo(false), 2200);
    } catch (error) {
      console.warn("[PerfilDrawer] upload foto:", error?.code || error?.message || error);
      const code = String(error?.code || error?.message || "");
      const msg =
        error?.message === "foto_upload_timeout" || code === "imgbb_request_timeout"
          ? "A foto demorou para enviar. Tente novamente em uma rede melhor."
          : code === "imgbb_request_aborted"
            ? "O envio da foto foi interrompido. Tente novamente."
          : error?.message === "foto_grande"
            ? "Escolha uma imagem de ate 2 MB."
            : error?.message === "tipo_invalido"
              ? "Escolha um arquivo de imagem."
              : error?.message === "imgbb_config_missing" || code === "imgbb_config_missing"
                ? "ImgBB nao esta configurado. Defina IMGBB_API_KEY no servidor."
              : code === "firebase_admin_not_configured"
                ? "Firebase Admin precisa estar configurado para enviar a foto com seguranca."
              : code === "imgbb_upload_failed"
                ? "ImgBB recusou o upload da foto. Tente outra imagem."
            : error?.message === "foto_db_timeout"
              ? "A foto foi enviada, mas nao consegui salvar no perfil."
            : error?.message === "auth_missing" || code.includes("unauth")
              ? "Entre novamente para salvar a foto."
            : code.toLowerCase().includes("permission")
              ? "O Firebase recusou salvar a foto. Verifique as regras."
            : "Nao foi possivel salvar a foto.";

      setProfile((p) => ({
        ...p,
        fotoURL: fotoAnterior,
        photoURL: fotoAnterior,
        avatar: fotoAnterior || avatarAnterior,
      }));
      setPhotoSuccess("");
      setPhotoError(msg);
    } finally {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setUploadingPhoto(false);
    }
  }

  async function alterarFotoPerfil(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await handleProfilePhotoUpload(file);
  }

  const salvar = async (profileOverride = null) => {
    const currentUser = auth.currentUser;
    if (!uid || currentUser?.uid !== uid || !account || profileSaveInFlight.current) return false;
    profileSaveInFlight.current = true;

    const profileToSave = profileOverride && typeof profileOverride === "object" && !profileOverride.nativeEvent
      ? profileOverride
      : profile;

    setSalvando(true);
    setSalvo(false);
    setProfileSaveError("");
    let savedPrivately = false;

    try {
      const corre = {
        ativo: !!profileToSave.isCorre,
        titulo: profileToSave.correTitulo || "Corre rápido",
        bio: profileToSave.correBio || "",
        transporte: profileToSave.correTransporte || "",
        regiao: profileToSave.correRegiao || profileToSave.cidade || "",
        disponibilidade: profileToSave.correDisponibilidade || "",
        experiencia: profileToSave.correExperiencia || "",
      };

      const profissional = {
        ativo: !!profileToSave.isProfissional,
        titulo: profileToSave.titulo || "",
        descricao: profileToSave.descricao || "",
        preco: profileToSave.preco || "",
        whatsapp: profileToSave.whatsapp || "",
        regiao: profileToSave.profRegiao || profileToSave.cidade || "",
        experiencia: profileToSave.profExperiencia || "",
        statusProfissional: profileToSave.statusProfissional || "disponivel",
        ocupadoAte: profileToSave.ocupadoAte || "",
        agendaAberta: profileToSave.agendaAberta !== false,
      };

      const previousProfilePrivacy = readAccountPrivacy(account || {});
      const fotoPrincipal = pickFoto(profileToSave.fotoURL, profileToSave.photoURL, profileToSave.avatar);
      const publicProfileSnap = await get(ref(database, `publicProfiles/${uid}`));
      if (auth.currentUser !== currentUser) throw new Error("A sessão mudou. Abra o perfil novamente.");
      const shouldSyncPublicWorkProfile = !!(publicProfileSnap?.exists?.() && publicProfileSnap.val());
      const profilePublic = withoutPortfolioFields(profileToSave);
      delete profilePublic.aparencia;
      delete profilePublic.privacy;
      for (const key of ["plano", "assinatura", "visivel", "notificacoes", "notificationPreferences", "modoEconomico", "animacoes",
        "mapMostrarOnline", "mapAoVivo", "mapLimiteOnline", "agendaAberta", "statusProfissional", "ocupadoAte",
        "profileVisible", "profileVisibilityExplicit", "showOnlineStatus", "allowPublicContact", "pushNotifications", "push"]) delete profilePublic[key];
      delete profilePublic.cpf;
      delete profilePublic.cpfDigits;
      delete profilePublic.cpfVerificacao;
      delete profilePublic.cpfMasked;
      delete profilePublic.cpfStatus;
      delete profilePublic.documento;
      delete profilePublic.documentoVerificacao;
      delete profilePublic.telefone;
      delete profilePublic.corre;
      delete profilePublic.profissional;
      delete profilePublic.phone;
      delete profilePublic.email;
      delete profilePublic.dataNascimento;
      delete profilePublic.bairro;

      const changes = {};
      const privateDetails = {
        ...profilePublic,
        fotoURL: fotoPrincipal || null,
        photoURL: fotoPrincipal || null,
        avatar: fotoPrincipal || profileToSave.avatarEmoji || "",
        atualizadoEm: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      for (const [field, value] of Object.entries(privateDetails)) changes[`profile/${field}`] = value;
      for (const [group, fields] of Object.entries({ corre, profissional })) {
        for (const [field, value] of Object.entries({ ...fields, fotoURL: fotoPrincipal || null, photoURL: fotoPrincipal || null })) {
          changes[`${group}/${field}`] = value;
          changes[`profile/${group}/${field}`] = value;
        }
      }

      await update(ref(database, `${userBasePath}`), {
        ...changes,
        nome: profileToSave.nome,
        fotoURL: fotoPrincipal || null,
        photoURL: fotoPrincipal || null,
        avatar: fotoPrincipal || profileToSave.avatarEmoji || "",
        avatarEmoji: profileToSave.avatarEmoji || "",
        cidade: profileToSave.cidade || "",
        bairro: profileToSave.bairro || "",
        telefone: profileToSave.telefone || "",
        phone: profileToSave.telefone || "",
        email: profileToSave.email || auth.currentUser?.email || "",
        dataNascimento: profileToSave.dataNascimento || "",
        bio: profileToSave.bio || "",
        isCorre: !!profileToSave.isCorre,
        isProfissional: !!profileToSave.isProfissional,
        atualizadoEm: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      savedPrivately = true;
      if (auth.currentUser !== currentUser) return false;

      if (shouldSyncPublicWorkProfile) {
        const result = await runTransaction(ref(database, `publicProfiles/${uid}`), (current) => {
          if (!current || auth.currentUser !== currentUser) return undefined;
          const currentStatus = normalizeProfileStatus(current);
          if (blockedPublicProfileStatuses.has(currentStatus)) return current;
          const currentPrivacy = {
            ...previousProfilePrivacy,
            profileVisible: current.profileVisible ?? previousProfilePrivacy.profileVisible,
            profileVisibilityExplicit: current.profileVisibilityExplicit ?? previousProfilePrivacy.profileVisibilityExplicit,
            showOnlineStatus: current.showOnlineStatus ?? previousProfilePrivacy.showOnlineStatus,
            allowPublicContact: current.allowPublicContact ?? previousProfilePrivacy.allowPublicContact,
          };
          const publicProfilePayload = profileToPublicProfile({
            ...profileToSave, visivel: current.visivel ?? profileToSave.visivel,
            agendaAberta: current.agendaAberta ?? profileToSave.agendaAberta,
            statusProfissional: current.statusProfissional ?? profileToSave.statusProfissional,
            ocupadoAte: current.ocupadoAte ?? profileToSave.ocupadoAte,
          }, uid, fotoPrincipal, currentPrivacy);

          return projectPublicProfileForWrite({
            current,
            payload: {
              ...publicProfilePayload,
              uid,
              id: uid,
              profileStatus: current.profileStatus ?? publicProfilePayload.profileStatus,
              createdAt: current?.createdAt || publicProfilePayload.createdAt || serverTimestamp(),
              updatedAt: serverTimestamp(),
              atualizadoEm: serverTimestamp(),
            },
          });
        });
        if (!result.committed) throw new Error("public_profile_write_aborted");
      }
      if (auth.currentUser !== currentUser) return false;

      try {
        if (fotoPrincipal) window.localStorage.setItem("fotoURL", fotoPrincipal);
        if (profileToSave.avatarEmoji) window.localStorage.setItem("avatarEmoji", profileToSave.avatarEmoji);
      } catch {}

      setSalvo(true);
      setTimeout(() => setSalvo(false), 2200);
      return true;
    } catch {
      setProfileSaveError(savedPrivately
        ? "Os dados da conta foram salvos. O perfil público não foi atualizado. Tente novamente."
        : "Não foi possível salvar o perfil agora. Confira sua sessão e tente novamente.");
      return false;
    } finally {
      profileSaveInFlight.current = false;
      setSalvando(false);
    }
  };

  if (!open) return null;
  if (!uid) return null;

  const fotoPrincipal = pickFoto(profile.fotoURL, profile.photoURL, profile.avatar);
  const pushAtivo = pushInfo.notificationsV2Enabled
    ? pushInfo.deviceRegistered === true
    : profile.pushNotifications?.enabled === true;
  const pushPermission = pushInfo.permission || "default";
  const pushCanUse =
    pushInfo.supported &&
    pushInfo.serviceWorkerAvailable !== false &&
    vapidConfigured;
  const professionalMode = tab === "profissional";
  const portfolioItems = normalizePortfolio(profile.profPortfolio);
  const professionalReputation = professionalStats ? {
    rating: professionalStats.notaMedia, reviewCount: professionalStats.avaliacoes,
    completedServices: professionalStats.concluidos, memberSince: profile.createdAt,
    averageResponseTimeMs: professionalStats.tempoMedioRespostaMs, responseSamples: professionalStats.amostrasResposta,
    returningClients: professionalStats.clientesRecorrentes,
  } : undefined;
  const selectedWorkMode = profile.isCorre && profile.isProfissional
    ? "ambos"
    : profile.isProfissional
      ? "profissional"
      : "corre";
  const setProfessionalWorkMode = (mode) => {
    setProfile((prev) => ({
      ...prev,
      isCorre: mode === "corre" || mode === "ambos",
      isProfissional: mode === "profissional" || mode === "ambos",
    }));
  };
  const setProfessionalProfileType = (field, checked) => {
    setProfile((prev) => {
      const next = { ...prev, [field]: checked };
      if (!next.isCorre && !next.isProfissional) {
        return prev;
      }
      return next;
    });
  };
  const goProfessionalProfileStep = (step) => {
    setProfessionalProfileStep(step);
    window.setTimeout(() => {
      drawerScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }, 40);
  };
  const salvarPerfilProfissional = async () => {
    if (await salvar()) goProfessionalProfileStep("saved");
  };
  const profPages = {
    perfilProfissional: {
      title: "Meu perfil profissional",
      desc: "Como você trabalha no Corre Aqui.",
    },
    portfolio: {
      title: "Portfólio de serviços",
      desc: "Adicione trabalhos para os clientes conhecerem seu servico.",
    },
    avaliacoes: {
      title: "Avaliações recebidas",
      desc: "Avaliações de clientes após seus atendimentos.",
    },
  };
  const currentProfSection = ["perfilProfissional", "portfolio", "avaliacoes"].includes(profSection) ? profSection : "perfilProfissional";
  const drawerPages = {
    dados: { title: "Dados pessoais" }, enderecos: { title: "Meus endereços" },
    config: { title: "Configurações" }, ajuda: { title: "Ajuda e suporte" },
    assinaturas: { title: "Assinaturas e benefícios" }, favoritos: { title: "Favoritos" },
    avaliacoesCliente: { title: "Avaliações como cliente", desc: "Avaliações que você enviou após um atendimento." },
    excluirConta: { title: "Solicitar exclusão da conta" }, corre: { title: "Perfil Corre" },
  };
  const drawerPage = professionalMode ? profPages[currentProfSection] : drawerPages[tab] || drawerPages.config;
  const openFromSettings = (next) => { setReturnTab("config"); setTab(next); };
  const back = () => {
    if (returnTab) { setTab(returnTab); setReturnTab(""); }
    else onClose?.();
  };
  const updateAddressDraft = (field, value) => {
    setAddressAviso("");
    setAddressDraft((prev) => ({
      ...prev,
      [field]: value,
      ...(["cep", "rua", "numero", "bairro", "cidade"].includes(field) && prev[field] !== value ? { lat: null, lng: null } : {}),
    }));
  };

  const usarLocalizacaoAtual = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setAddressAviso("Localizacao nao disponivel neste aparelho.");
      return;
    }

    setAddressAviso("Buscando sua localizacao...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude);
        const lng = Number(pos.coords.longitude);
        setAddressDraft((prev) => ({
          ...prev,
          lat,
          lng,
        }));
        setAddressAviso("Localizacao adicionada ao endereco.");
      },
      () => setAddressAviso("Nao foi possivel usar sua localizacao agora."),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  };

  const editarEndereco = (address) => {
    setAddressMapOpen(false);
    setAddressEditingId(address.id || "");
    setAddressDraft({
      ...createEmptyAddressDraft(),
      ...address,
      nomeLocal: address.nomeLocal || address.nome || "",
    });
    setAddressAviso("");
    window.setTimeout(() => {
      drawerScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }, 40);
  };

  const limparEnderecoForm = () => {
    setAddressMapOpen(false);
    setAddressDraft(createEmptyAddressDraft());
    setAddressEditingId("");
    setAddressAviso("");
  };

  const salvarEndereco = async () => {
    const nomeLocal = String(addressDraft.nomeLocal || "").trim();
    const rua = String(addressDraft.rua || "").trim();
    const numero = String(addressDraft.numero || "").trim();
    const bairro = String(addressDraft.bairro || "").trim();
    const cidade = String(addressDraft.cidade || "").trim();

    if (!nomeLocal || !rua || !numero || !bairro || !cidade) {
      setAddressAviso("Preencha nome do local, rua, numero, bairro e cidade.");
      return;
    }

    const id = addressEditingId || `address_${Date.now()}`;
    const antigo = addresses.find((item) => item.id === id) || {};
    const payload = {
      id,
      nomeLocal,
      nome: nomeLocal,
      cep: String(addressDraft.cep || "").trim(),
      rua,
      numero,
      complemento: String(addressDraft.complemento || "").trim(),
      bairro,
      cidade,
      referencia: String(addressDraft.referencia || "").trim(),
      lat: Number.isFinite(addressDraft.lat) ? addressDraft.lat : null,
      lng: Number.isFinite(addressDraft.lng) ? addressDraft.lng : null,
      criadoEm: antigo.criadoEm || Date.now(),
      updatedAt: Date.now(),
      atualizadoEm: serverTimestamp(),
    };

    setAddressSaving(true);
    setAddressAviso("");
    try {
      await set(ref(database, `enderecos/${uid}/${id}`), payload);
      setAddressDraft(createEmptyAddressDraft());
      setAddressEditingId("");
      setAddressAviso("Endereco salvo.");
    } catch (error) {
      console.error("[ENDERECOS] erro ao salvar", error);
      setAddressAviso(error?.message || "Nao foi possivel salvar o endereco agora.");
    } finally {
      setAddressSaving(false);
    }
  };

  const removerEndereco = async (id) => {
    if (!id || addressSaving) return;
    const confirmar = typeof window === "undefined" || window.confirm("Remover este endereco?");
    if (!confirmar) return;

    setAddressSaving(true);
    setAddressAviso("");
    try {
      await set(ref(database, `enderecos/${uid}/${id}`), null);
      if (addressEditingId === id) limparEnderecoForm();
      setAddressAviso("Endereco removido.");
    } catch (error) {
      console.error("[ENDERECOS] erro ao remover", error);
      setAddressAviso(error?.message || "Nao foi possivel remover o endereco agora.");
    } finally {
      setAddressSaving(false);
    }
  };

  return (
    <div inert={suspended || undefined} aria-hidden={suspended || undefined}
      className={`fixed inset-0 z-[100000] bg-white ${suspended ? "invisible" : ""}`}>
      <motion.aside ref={drawerScrollRef} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
        className="h-[100dvh] w-full overflow-y-auto overscroll-contain bg-white text-slate-950" data-account-page={tab}>
        <AccountHeader title={drawerPage.title} description={drawerPage.desc} onBack={back} />
        <div className="mx-auto min-h-0 max-w-4xl pb-[max(1rem,env(safe-area-inset-bottom))]">
          {profileSaveError && ['dados', 'corre', 'profissional'].includes(tab) ? (
            <p role="alert" className="mx-3 mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{profileSaveError}</p>
          ) : null}
          {tab === "config" && (
            <AccountSettings uid={uid} account={account} hasWorkProfile={Boolean(publicWorkProfile.value)}
              agendaOpen={(publicWorkProfile.value?.agendaAberta ?? account?.settings?.work?.agendaOpen) !== false}
              region={profile.isProfissional ? profile.profRegiao : profile.correRegiao}
              city={publicWorkProfile.value?.cidade || profile.cidade}
              push={{ active: pushAtivo, canUse: pushCanUse, permission: pushPermission, notice: pushAviso, saving: pushSalvando, testing: pushTestando,
                deviceId: pushInfo.deviceId || "", v2: pushInfo.notificationsV2Enabled, test: testarPush, toggle: (enabled) => enabled ? ativarPush() : desativarPush() }}
              onOpenDados={() => openFromSettings("dados")} onOpenArea={() => {
                openFromSettings("profissional"); setProfSection("perfilProfissional"); setProfessionalProfileStep("form");
              }}
              onLogout={() => { setLogoutError(""); setLogoutConfirmOpen(true); }} onDeleteAccount={() => openFromSettings("excluirConta")} />
          )}
          {tab === "assinaturas" && <main className="mx-auto max-w-3xl px-3 py-4 sm:px-6"><SubscriptionStatusCard /></main>}
          {tab === "ajuda" && <AccountHelp uid={uid} onAssistant={openAssistantHelpCenter}
            onClientTutorial={() => iniciarTutorialManual("cliente")} onWorkerTutorial={() => iniciarTutorialManual("trabalhar")} /> }
          {tab === "favoritos" && <AccountFavorites uid={uid} onPick={onPickFavorite} />}
          {tab === "avaliacoesCliente" && <AccountReviews key="given" uid={uid} direction="given" />}
          {tab === "excluirConta" && <main className="mx-auto max-w-3xl px-4 py-4 sm:px-6"><SupportRequestForm uid={uid} type="account_deletion" onCancel={back} /></main>}
          {tab === "dados" && (
            <div className="mx-auto mt-3 max-w-5xl md:mt-5">
              <section className="bg-white px-3 py-3 sm:px-6">
                <div className="border-b border-slate-200 pb-4">
                  <div className="grid gap-5 md:grid-cols-[1fr_auto_1fr] md:items-center">
                    <div>
                      <div className="text-base font-black text-blue-950">Foto de perfil</div>
                      <p className="mt-2 max-w-xs text-sm font-semibold leading-relaxed text-slate-500">
                        Escolha uma foto para seu perfil. Ela sera exibida para outros usuarios.
                      </p>
                    </div>

                    <label className={["relative mx-auto grid h-20 w-20 cursor-pointer place-items-center rounded-full border-2 border-[#ffd21a] bg-blue-50 md:h-24 md:w-24", fotoSalvando ? "pointer-events-none opacity-80" : ""].join(" ")}>
                      <input
                        type="file"
                        accept="image/*"
                        disabled={fotoSalvando}
                        className="peer sr-only"
                        aria-label="Alterar foto do perfil"
                        onChange={alterarFotoPerfil}
                      />
                      {fotoPrincipal ? (
                        <span
                          className="h-full w-full rounded-full bg-cover bg-center"
                          style={{ backgroundImage: `url(${JSON.stringify(fotoPrincipal)})` }}
                          aria-label="Foto do perfil"
                        />
                      ) : (
                        <span className="text-blue-700"><AccountIcon name="user" className="size-8" /></span>
                      )}
                      <span className="absolute -bottom-1 -right-1 grid size-8 place-items-center rounded-full border-2 border-white bg-blue-700 text-white peer-focus-visible:ring-2 peer-focus-visible:ring-blue-700">
                        <AccountIcon name="camera" className="size-4" />
                      </span>
                    </label>

                    <div className="flex md:justify-end">
                      <button
                        type="button"
                        onClick={() => setProfile((p) => ({ ...p, fotoURL: "", photoURL: "", avatar: p.avatarEmoji || "" }))}
                        className="h-11 rounded-2xl border border-rose-200 bg-white px-5 text-sm font-black text-rose-500 transition hover:bg-rose-50"
                      >
                        Remover foto
                      </button>
                    </div>
                  </div>
                  {fotoAviso ? (
                    <div className="mt-3 rounded-2xl border border-blue-100 bg-white px-3 py-2 text-xs font-bold text-blue-800">
                      {fotoAviso}
                    </div>
                  ) : null}
                </div>

                <div className="mt-6 grid gap-4">
                  <Field label="Nome completo">
                    <input
                      value={profile.nome}
                      onChange={(e) => setProfile((p) => ({ ...p, nome: e.target.value }))}
                      placeholder="Seu nome"
                      className={inputClass()}
                    />
                  </Field>

                  <Field label="Telefone">
                    <div className="grid grid-cols-[132px_1fr] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm focus-within:ring-2 focus-within:ring-blue-100">
                      <div className="flex items-center gap-2 border-r border-slate-200 px-4 text-sm font-black text-slate-700">
                        <span>🇧🇷</span>
                        <span>+55</span>
                      </div>
                      <input
                        value={profile.telefone}
                        onChange={(e) => setProfile((p) => ({ ...p, telefone: e.target.value }))}
                        inputMode="tel"
                        placeholder="(21) 99999-9999"
                        className="h-14 w-full bg-transparent px-4 text-sm font-bold text-slate-700 outline-none md:h-16"
                      />
                    </div>
                  </Field>

                  <Field label="E-mail">
                    <input
                      value={profile.email}
                      onChange={(e) => setProfile((p) => ({ ...p, email: e.target.value }))}
                      type="email"
                      placeholder="voce@email.com"
                      className={inputClass()}
                    />
                  </Field>

                  <div className="grid gap-4 md:grid-cols-2">
                    <Field label="Cidade">
                      <input
                        value={profile.cidade}
                        onChange={(e) => setProfile((p) => ({ ...p, cidade: e.target.value }))}
                        placeholder="Nova Iguacu"
                        className={inputClass()}
                      />
                    </Field>
                    <Field label="Bairro">
                      <input
                        value={profile.bairro}
                        onChange={(e) => setProfile((p) => ({ ...p, bairro: e.target.value }))}
                        placeholder="Centro"
                        className={inputClass()}
                      />
                    </Field>
                  </div>

                  <Field label="Data de nascimento (opcional)">
                    <input
                      value={profile.dataNascimento}
                      onChange={(e) => setProfile((p) => ({ ...p, dataNascimento: e.target.value }))}
                      type="date"
                      className={inputClass()}
                    />
                  </Field>
                </div>

                <div className="mt-4 border-y border-slate-200">
                  <AccountRow icon="shield" title="Privacidade" description="Use Configurações para escolher quais informações ficam visíveis." />
                </div>

                <button
                  type="button"
                  onClick={() => void salvar()}
                  disabled={!account || salvando || fotoSalvando}
                  className="mt-6 h-14 w-full rounded-2xl bg-blue-700 text-base font-black text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98] md:h-16 md:rounded-[24px]"
                >
                  {fotoSalvando ? "Salvando foto..." : salvando ? "Salvando..." : salvo ? "Alteracoes salvas" : "Salvar alteracoes"}
                </button>
              </section>
            </div>
          )}

          {tab === "enderecos" && (
            <div className="mx-auto mt-3 max-w-6xl md:mt-5">
              <section className="bg-white px-3 py-3 sm:px-6">
                <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
                  <div className="rounded-[24px] border border-slate-200 bg-slate-50/80 p-4 md:rounded-[30px] md:p-5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-base font-black text-blue-950">
                          {addressEditingId ? "Editar endereco" : "Novo endereco"}
                        </div>
                        <div className="mt-1 text-xs font-bold text-slate-500">Nome, CEP, rua, numero e referencia.</div>
                      </div>
                      <button
                        type="button"
                        onClick={usarLocalizacaoAtual}
                        className="h-10 shrink-0 rounded-xl border border-blue-100 bg-white px-3 text-xs font-black text-blue-700 shadow-sm transition hover:bg-blue-50 active:scale-[0.98]"
                      >
                        Usar localizacao atual
                      </button>
                    </div>

                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <Field label="Nome do local">
                        <input
                          value={addressDraft.nomeLocal}
                          onChange={(e) => updateAddressDraft("nomeLocal", e.target.value)}
                          placeholder="Casa, trabalho, cliente..."
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="CEP">
                        <input
                          value={addressDraft.cep}
                          onChange={(e) => updateAddressDraft("cep", e.target.value)}
                          inputMode="numeric"
                          placeholder="00000-000"
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="Rua">
                        <input
                          value={addressDraft.rua}
                          onChange={(e) => updateAddressDraft("rua", e.target.value)}
                          placeholder="Rua, avenida..."
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="Numero">
                        <input
                          value={addressDraft.numero}
                          onChange={(e) => updateAddressDraft("numero", e.target.value)}
                          placeholder="123"
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="Complemento">
                        <input
                          value={addressDraft.complemento}
                          onChange={(e) => updateAddressDraft("complemento", e.target.value)}
                          placeholder="Apto, bloco, casa..."
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="Bairro">
                        <input
                          value={addressDraft.bairro}
                          onChange={(e) => updateAddressDraft("bairro", e.target.value)}
                          placeholder="Centro"
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="Cidade">
                        <input
                          value={addressDraft.cidade}
                          onChange={(e) => updateAddressDraft("cidade", e.target.value)}
                          placeholder="Nova Iguacu"
                          className={inputClass()}
                        />
                      </Field>
                      <Field label="Referencia">
                        <input
                          value={addressDraft.referencia}
                          onChange={(e) => updateAddressDraft("referencia", e.target.value)}
                          placeholder="Perto da praca, portao azul..."
                          className={inputClass()}
                        />
                      </Field>
                    </div>

                    <button type="button" aria-expanded={addressMapOpen} onClick={() => setAddressMapOpen((open) => !open)}
                      className="mt-2 min-h-11 text-sm font-bold text-blue-800">{addressMapOpen ? "Fechar mapa" : "Marcar este endereço no mapa"}</button>
                    {addressMapOpen ? <ServicePointMap center={addressDraft} onClose={() => setAddressMapOpen(false)} onSelect={(point) => {
                      if (auth.currentUser?.uid !== uid) return;
                      setAddressDraft((current) => ({ ...current, ...point }));
                      setAddressMapOpen(false);
                      setAddressAviso("Ponto adicionado ao endereço. Salve para usar na busca.");
                    }} /> : null}

                    {addressAviso ? (
                      <div className="mt-4 rounded-2xl border border-blue-100 bg-white px-4 py-3 text-sm font-bold text-blue-800">
                        {addressAviso}
                      </div>
                    ) : null}

                    <div className="mt-5 grid gap-2 sm:grid-cols-[1fr_auto]">
                      <button
                        type="button"
                        onClick={salvarEndereco}
                        disabled={addressSaving}
                        className="h-12 rounded-2xl bg-blue-700 px-5 text-sm font-black text-white transition hover:bg-blue-800 active:scale-[0.98] disabled:opacity-60"
                      >
                        {addressSaving ? "Salvando..." : "Salvar endereco"}
                      </button>
                      {addressEditingId ? (
                        <button
                          type="button"
                          onClick={limparEnderecoForm}
                          className="h-12 rounded-2xl border border-slate-200 bg-white px-5 text-sm font-black text-slate-600 transition hover:bg-slate-50"
                        >
                          Cancelar edicao
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="rounded-[24px] border border-blue-100 bg-blue-50/60 p-4 md:rounded-[30px]">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-base font-black text-blue-950">Enderecos salvos</div>
                        <div className="mt-1 text-xs font-bold text-slate-500">
                          {currentAddressesStatus.loaded ? `${addresses.length} local(is)` : "Carregando locais..."}
                        </div>
                      </div>
                      <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-100 text-blue-800"><AccountIcon name="pin" /></div>
                    </div>

                    <div className="mt-4 space-y-3">
                      {!currentAddressesStatus.loaded ? (
                        <ListPanelSkeleton label="Carregando endereços" rows={2} showHeader={false} />
                      ) : currentAddressesStatus.error ? (
                        <div role="alert" className="rounded-[20px] border border-amber-200 bg-amber-50 px-4 py-5 text-sm font-bold text-amber-800">
                          {currentAddressesStatus.error}
                        </div>
                      ) : addresses.length ? addresses.map((address) => (
                        <article key={address.id} className="rounded-[20px] border border-slate-200 bg-white p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="truncate text-sm font-black text-blue-950">{address.nomeLocal || address.nome || "Endereco"}</div>
                              <div className="mt-1 text-xs font-semibold leading-relaxed text-slate-500">{addressLine(address)}</div>
                              {address.referencia ? (
                                <div className="mt-2 line-clamp-2 text-[11px] font-bold text-slate-400">{address.referencia}</div>
                              ) : null}
                            </div>
                          </div>
                          <div className="mt-3 grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => editarEndereco(address)}
                              className="h-9 rounded-xl border border-blue-100 bg-blue-50 text-xs font-black text-blue-700"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => removerEndereco(address.id)}
                              disabled={addressSaving}
                              className="h-9 rounded-xl border border-rose-100 bg-rose-50 text-xs font-black text-rose-600 disabled:opacity-60"
                            >
                              Remover
                            </button>
                          </div>
                        </article>
                      )) : (
                        <div className="rounded-[20px] border border-dashed border-blue-200 bg-white/70 px-4 py-8 text-center">
                          <div className="mx-auto w-fit text-blue-700"><AccountIcon name="pin" className="size-6" /></div>
                          <div className="mt-2 text-sm font-black text-blue-950">Nenhum endereco cadastrado</div>
                          <div className="mt-1 text-xs font-semibold text-slate-500">Salve seu primeiro local para usar nos pedidos.</div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            </div>
          )}

          {tab === "corre" && (
            <div className="mx-auto max-w-3xl space-y-3 px-3 py-2 sm:px-6">
              <AccountRow icon="briefcase" title="Ativar currículo de Corre" description="Apareça para bicos rápidos e pedidos do bairro.">
                <AccountSwitch
                  checked={profile.isCorre}
                  onChange={(checked) => setProfile((p) => ({ ...p, isCorre: checked }))}
                  title="Ativar currículo de Corre"
                />
              </AccountRow>

              {profile.isCorre && (
                <div className="space-y-3 md:space-y-4">
                  <Field label="Título do Corre">
                    <input
                      value={profile.correTitulo}
                      onChange={(e) =>
                        setProfile((p) => ({
                          ...p,
                          correTitulo: e.target.value,
                        }))
                      }
                      placeholder="Ex: Faço serviços rápidas, compras e pequenos corres"
                      className={inputClass()}
                    />
                  </Field>

                  <Field label="Resumo / currículo do Corre">
                    <textarea
                      value={profile.correBio}
                      onChange={(e) =>
                        setProfile((p) => ({ ...p, correBio: e.target.value }))
                      }
                      placeholder="Conte que tipo de corre você faz, como trabalha e sua experiência."
                      className={inputClass("min-h-20 resize-y md:min-h-28")}
                    />
                  </Field>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:gap-3">
                    <Field label="Transporte">
                      <select
                        value={profile.correTransporte}
                        onChange={(e) =>
                          setProfile((p) => ({
                            ...p,
                            correTransporte: e.target.value,
                          }))
                        }
                        className={inputClass()}
                      >
                        <option value="" className="text-black">
                          Selecione
                        </option>
                        <option value="A pé" className="text-black">
                          A pé
                        </option>
                        <option value="Bike" className="text-black">
                          Bike
                        </option>
                        <option value="Moto" className="text-black">
                          Moto
                        </option>
                        <option value="Carro" className="text-black">
                          Carro
                        </option>
                        <option value="Van" className="text-black">
                          Van
                        </option>
                      </select>
                    </Field>

                    <Field label="Região que atende">
                      <input
                        value={profile.correRegiao}
                        onChange={(e) =>
                          setProfile((p) => ({
                            ...p,
                            correRegiao: e.target.value,
                          }))
                        }
                        placeholder="Ex: Nova Iguaçu, Centro, bairros próximos"
                        className={inputClass()}
                      />
                    </Field>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:gap-3">
                    <Field label="Disponibilidade">
                      <input
                        value={profile.correDisponibilidade}
                        onChange={(e) =>
                          setProfile((p) => ({
                            ...p,
                            correDisponibilidade: e.target.value,
                          }))
                        }
                        placeholder="Ex: Noites, fins de semana, qualquer hora"
                        className={inputClass()}
                      />
                    </Field>

                    <Field label="Experiência">
                      <input
                        value={profile.correExperiencia}
                        onChange={(e) =>
                          setProfile((p) => ({
                            ...p,
                            correExperiencia: e.target.value,
                          }))
                        }
                        placeholder="Ex: 2 anos fazendo serviços e compras"
                        className={inputClass()}
                      />
                    </Field>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* PROFISSIONAL */}
          {tab === "profissional" && (
            <div className="min-h-[calc(100dvh-7rem)] space-y-3 md:space-y-4">
              {currentProfSection === "perfilProfissional" && (
                <section data-tutorial="perfil-profissional" className="mx-auto w-full max-w-[430px] rounded-[26px] border border-slate-200 bg-white p-4 text-slate-950 md:max-w-[520px] md:rounded-[32px] md:p-5">
                  {professionalReputation || publicWorkProfile.value ? (
                    <ProfessionalReputationSummary data-tutorial="reputacao" source={publicWorkProfile.value} reputation={professionalReputation} compact />
                  ) : !publicWorkProfile.loaded ? <p role="status" className="text-sm text-slate-600">Carregando reputação…</p> : null}
                  {professionalProfileStep === "choice" && (
                    <div className="pt-8">
                      <h3 className="text-xl font-black leading-tight text-blue-950 md:text-2xl">Como você trabalha?</h3>
                      <p className="mt-2 text-sm font-semibold leading-relaxed text-slate-600">Escolha sua modalidade ou ative as duas.</p>

                      <div className="mt-6 space-y-3">
                        {[
                          {
                            id: "corre",
                            icon: "corre",
                            title: WORK_MODALITIES.corre.label,
                            desc: WORK_MODALITIES.corre.examples,
                            tone: WORK_MODALITY_TONES.corre,
                          },
                          {
                            id: "profissional",
                            icon: "profissional",
                            title: WORK_MODALITIES.profissional.label,
                            desc: WORK_MODALITIES.profissional.examples,
                            tone: WORK_MODALITY_TONES.profissional,
                          },
                          {
                            id: "ambos",
                            icon: "ambos",
                            title: "Corre e Profissional",
                            desc: "Tarefas do dia a dia e serviços especializados.",
                            tone: "bg-slate-100 text-blue-950",
                          },
                        ].map((option) => {
                          const active = selectedWorkMode === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => setProfessionalWorkMode(option.id)}
                              aria-pressed={active}
                              className={[
                                "flex min-h-[64px] w-full items-center gap-3 rounded-xl border bg-white p-2.5 text-left transition active:scale-[0.99]",
                                active ? "border-blue-300 bg-blue-50" : "border-slate-200 hover:border-blue-200",
                              ].join(" ")}
                            >
                              <span className={["grid h-12 w-12 shrink-0 place-items-center rounded-full", option.tone].join(" ")}>
                                <WorkModeIcon type={option.icon} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-sm font-black text-blue-950">{option.title}</span>
                                <span className="mt-1 block text-xs font-semibold leading-snug text-slate-500">{option.desc}</span>
                              </span>
                              <span className={["grid h-5 w-5 shrink-0 place-items-center rounded-full border-2", active ? "border-blue-600" : "border-slate-300"].join(" ")}>
                                {active ? <span className="h-2.5 w-2.5 rounded-full bg-blue-600" /> : null}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        onClick={() => goProfessionalProfileStep("form")}
                        className="mt-12 h-12 w-full rounded-xl bg-blue-700 text-sm font-black text-white transition hover:bg-blue-800 active:scale-[0.98]"
                      >
                        Continuar
                      </button>
                    </div>
                  )}

                  {professionalProfileStep === "form" && (
                    <div className="space-y-5 pt-8">
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-sm font-black text-blue-950">Corre rápido <span className="font-semibold text-slate-400">(opcional)</span></div>
                          <MiniSwitch
                            checked={profile.isCorre}
                            onChange={(checked) => setProfessionalProfileType("isCorre", checked)}
                            label="Ativar Corre rapido"
                          />
                        </div>

                        {profile.isCorre && (
                          <div className="space-y-3">
                            <Field label="Transporte">
                              <select
                                value={profile.correTransporte}
                                onChange={(e) => setProfile((p) => ({ ...p, correTransporte: e.target.value }))}
                                className={inputClass("h-12")}
                              >
                                <option value="" className="text-black">Selecione</option>
                                <option value="A pé" className="text-black">A pé</option>
                                <option value="Bike" className="text-black">Bike</option>
                                <option value="Moto" className="text-black">Moto</option>
                                <option value="Carro" className="text-black">Carro</option>
                                <option value="Van" className="text-black">Van</option>
                              </select>
                            </Field>

                            <Field label="Região principal">
                              <input
                                value={profile.correRegiao}
                                onChange={(e) => setProfile((p) => ({ ...p, correRegiao: e.target.value }))}
                                placeholder="Nova Iguaçu - RJ"
                                className={inputClass("h-12")}
                              />
                            </Field>
                          </div>
                        )}
                      </div>

                      <div className="space-y-3 border-t border-slate-100 pt-5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-sm font-black text-blue-950">Serviços profissionais <span className="font-semibold text-slate-400">(opcional)</span></div>
                          <MiniSwitch
                            checked={profile.isProfissional}
                            onChange={(checked) => setProfessionalProfileType("isProfissional", checked)}
                            label="Ativar servicos profissionais"
                          />
                        </div>

                        {profile.isProfissional && (
                          <div className="space-y-3">
                            <Field label="Profissão principal">
                              <input
                                value={profile.titulo}
                                onChange={(e) => setProfile((p) => ({ ...p, titulo: e.target.value }))}
                                placeholder="Eletricista"
                                className={inputClass("h-12")}
                              />
                            </Field>

                            <Field label="Região que atende">
                              <input value={profile.profRegiao} onChange={(event) => setProfile((current) => ({ ...current, profRegiao: event.target.value }))}
                                placeholder="Ex.: Nova Iguaçu e arredores" maxLength={120} className={inputClass("h-12")} />
                            </Field>

                            <Field label="Resumo do serviço">
                              <textarea
                                value={profile.descricao}
                                onChange={(e) => setProfile((p) => ({ ...p, descricao: e.target.value }))}
                                placeholder="Instalações, manutenções e reparos elétricos."
                                maxLength={120}
                                className={inputClass("min-h-24 resize-none")}
                              />
                              <div className="mt-1 text-right text-[11px] font-bold text-slate-400">
                                {String(profile.descricao || "").length}/120
                              </div>
                            </Field>
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={salvarPerfilProfissional}
                        disabled={!account || salvando || fotoSalvando}
                        className="h-12 w-full rounded-xl bg-blue-700 text-sm font-black text-white transition hover:bg-blue-800 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {salvando || fotoSalvando ? "Salvando..." : "Salvar perfil"}
                      </button>
                    </div>
                  )}

                  {professionalProfileStep === "saved" && (
                    <div className="pt-10 text-center">
                      <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-emerald-100 text-emerald-600">
                        <WorkModeIcon type="check" />
                      </div>
                      <h3 className="mt-5 text-xl font-black text-blue-950">Perfil salvo!</h3>
                      <p className="mx-auto mt-2 max-w-[240px] text-sm font-semibold leading-relaxed text-slate-500">
                        Seu perfil está pronto para aparecer para clientes.
                      </p>

                      <div className="mt-8 space-y-3 text-left">
                        {profile.isCorre && (
                          <div className="flex items-center gap-3 rounded-[18px] border border-slate-200 bg-white p-3 shadow-sm">
                            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-blue-600 text-white">
                              <WorkModeIcon type="corre" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-black text-blue-950">Corre rápido</div>
                              <div className="mt-0.5 truncate text-xs font-semibold text-slate-500">
                                {(profile.correTransporte || "Transporte")} • {(profile.correRegiao || profile.cidade || "Região")}
                              </div>
                            </div>
                            <span className="rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-black text-emerald-700">Ativo</span>
                          </div>
                        )}

                        {profile.isProfissional && (
                          <div className="flex items-center gap-3 rounded-[18px] border border-slate-200 bg-white p-3 shadow-sm">
                            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-emerald-500 text-white">
                              <WorkModeIcon type="profissional" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-black text-blue-950">Serviços profissionais</div>
                              <div className="mt-0.5 truncate text-xs font-semibold text-slate-500">
                                {profile.titulo || "Profissional"}
                              </div>
                              {profile.descricao ? (
                                <div className="mt-1 line-clamp-2 text-xs font-semibold leading-snug text-slate-500">{profile.descricao}</div>
                              ) : null}
                            </div>
                            <span className="rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-black text-emerald-700">Ativo</span>
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={back}
                        className="mt-8 h-12 w-full rounded-xl bg-blue-700 text-sm font-black text-white transition hover:bg-blue-800 active:scale-[0.98]"
                      >
                        Voltar
                      </button>
                      <button
                        type="button"
                        onClick={() => goProfessionalProfileStep("form")}
                        className="mt-3 w-full text-sm font-black text-blue-700"
                      >
                        Editar perfil
                      </button>
                    </div>
                  )}
                </section>
              )}

              {currentProfSection === "portfolio" && (
                <ProfessionalPortfolioSection
                  uid={uid}
                  user={auth.currentUser}
                  legacyServices={portfolioItems}
                  legacyReadStatus={currentPortfolioReadStatus}
                  professionalDetails={{
                    preco: profile.preco,
                    whatsapp: profile.whatsapp,
                    regiao: profile.profRegiao,
                    experiencia: profile.profExperiencia,
                  }}
                  onProfessionalDetailChange={(field, value) => {
                    const profileField = {
                      preco: "preco",
                      whatsapp: "whatsapp",
                      regiao: "profRegiao",
                      experiencia: "profExperiencia",
                    }[field];
                    if (profileField) setProfile((current) => ({ ...current, [profileField]: value }));
                  }}
                  onSaveProfessionalDetails={async () => { if (!await salvar()) throw new Error("profile_save_failed"); }}
                  profileSaving={salvando}
                />
              )}

              {currentProfSection === "avaliacoes" && <AccountReviews key="received" uid={uid} direction="received" />}
            </div>
          )}

          {tab === "corre" && (
            <div className="px-3 py-3 sm:px-6"><button type="button" onClick={() => void salvar()} disabled={!account || salvando || fotoSalvando}
              className="min-h-11 rounded-full bg-blue-700 px-5 text-sm font-black text-white hover:bg-blue-800 disabled:opacity-45">
              {salvando ? "Salvando…" : salvo ? "Salvo" : "Salvar perfil"}
            </button></div>
          )}
          {logoutConfirmOpen ? (
            <div
              className="fixed inset-0 z-[100300] flex items-end justify-center bg-slate-950/65 p-3 backdrop-blur-sm sm:items-center sm:p-5"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget && !logoutSubmitting) setLogoutConfirmOpen(false);
              }}
            >
              <motion.section
                initial={{ opacity: 0, y: 18, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="logout-confirm-title"
                aria-describedby="logout-confirm-description"
                className="w-full max-w-sm rounded-[26px] border border-slate-200 bg-white p-5 text-slate-950 sm:p-6"
              >
                <div className="grid h-11 w-11 place-items-center rounded-2xl bg-rose-50 text-rose-600" aria-hidden="true">
                  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 17l5-5-5-5" />
                    <path d="M15 12H3" />
                    <path d="M14 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  </svg>
                </div>
                <h2 id="logout-confirm-title" className="mt-4 text-xl font-black text-blue-950">Sair da conta?</h2>
                <p id="logout-confirm-description" className="mt-2 text-sm font-semibold leading-relaxed text-slate-600">
                  Voc&ecirc; precisar&aacute; entrar novamente para acessar o Corre Aqui.
                </p>
                {logoutError ? (
                  <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700" role="alert">
                    {logoutError}
                  </div>
                ) : null}
                <div className="mt-5 grid grid-cols-2 gap-2.5">
                  <button
                    ref={logoutCancelButtonRef}
                    type="button"
                    onClick={() => setLogoutConfirmOpen(false)}
                    disabled={logoutSubmitting}
                    className="min-h-11 rounded-2xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-100"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={sairDaConta}
                    disabled={logoutSubmitting}
                    className="min-h-11 rounded-2xl bg-rose-600 px-4 text-sm font-black text-white transition hover:bg-rose-500 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-rose-200"
                  >
                    {logoutSubmitting ? "Saindo..." : "Sair"}
                  </button>
                </div>
              </motion.section>
            </div>
          ) : null}

          <div className="h-8" />

        </div>

        
      </motion.aside>
    </div>
  );
}

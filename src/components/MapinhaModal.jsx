"use client";

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Circle, MapContainer, Marker, Polyline, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import { AccountIcon } from "./AccountNavigation";
import MapBasemap, { MapTileFeedback } from "./MapBasemap";
import "./leafletMap.css";
import { app, auth } from "@/lib/firebase";
import { FIREBASE_CLIENT_PROJECTS } from "@/lib/firebaseClientConfig";
import { findMapPosition } from "@/lib/mapGeolocation";
import { createMapNavigationSession, mapPoint, routeCoordinates } from "@/lib/mapNavigationResources";
import { subscribeSessionEnding } from "@/lib/sessionLogout";

const mapNavigation = createMapNavigationSession(auth, subscribeSessionEnding, { minRequestIntervalMs: 1100 });
const OSRM_DEMO_ENABLED = app.options.projectId === FIREBASE_CLIENT_PROJECTS.staging;
const EMPTY_ROUTE = [];
const ORIGIN_ICON = routePin("A", "route-pin--origin");
const DESTINATION_ICON = routePin("B", "route-pin--destination");

function routePin(letter, className) {
  return L.divIcon({
    className: "route-map-pin " + className,
    html: '<span aria-hidden="true">' + letter + "</span>",
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -14],
  });
}

function fitRoute(map, points, header, panel) {
  if (points.length === 0) return;
  const bounds = map.getContainer().getBoundingClientRect();
  const maxPadding = Math.max(0, bounds.height / 2 - 12);
  const top = header.current?.getBoundingClientRect().bottom ?? bounds.top;
  const bottom = panel.current?.getBoundingClientRect().top ?? bounds.bottom;
  const topPadding = Math.min(maxPadding, Math.max(24, top - bounds.top + 24));
  const bottomPadding = Math.min(maxPadding, Math.max(32, bounds.bottom - bottom + 24));
  map.fitBounds(points, {
    paddingTopLeft: [24, topPadding], paddingBottomRight: [24, bottomPadding],
    maxZoom: 16, animate: false,
  });
}

function RouteViewport({ owner, start, destination, route, centerRequest, header, panel, onTileStatusChange }) {
  const map = useMap();
  const centerRequestSeen = useRef(centerRequest);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const resources = mapNavigation.forUser(owner);
    const key = [start?.join(",") || "", destination?.join(",") || ""].join(";");
    const remember = () => {
      if (!resources || mapNavigation.forUser(owner) !== resources) return;
      const point = map.getCenter();
      resources.saveCamera(key, { center: [point.lat, point.lng], zoom: map.getZoom() });
    };

    const initialFrame = requestAnimationFrame(() => {
      map.invalidateSize({ pan: false, debounceMoveend: true });
      const camera = resources?.getCamera(key);
      if (camera) map.setView(camera.center, camera.zoom, { animate: false });
      else fitRoute(map, [start, destination].filter(Boolean), header, panel);
      map.on("moveend", remember);
      setReady(true);
    });

    let resizeFrame;
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => map.invalidateSize({ pan: false, debounceMoveend: true }));
    });
    resize?.observe(map.getContainer());

    return () => {
      cancelAnimationFrame(initialFrame);
      cancelAnimationFrame(resizeFrame);
      resize?.disconnect();
      map.off("moveend", remember);
    };
  }, [map, owner, start, destination, header, panel]);

  useEffect(() => {
    if (centerRequestSeen.current === centerRequest) return;
    centerRequestSeen.current = centerRequest;
    fitRoute(map, [start, destination, ...route].filter(Boolean), header, panel);
  }, [map, start, destination, route, centerRequest, header, panel]);

  return ready ? <MapBasemap onStatusChange={onTileStatusChange} /> : null;
}

const RouteMap = memo(function RouteMap({ owner, start, destination, accuracy, centerRequest, header, panel, onTileStatusChange, route }) {
  return <MapContainer center={destination || start} zoom={15} zoomControl={false}
    className="h-full w-full [&_.leaflet-bottom]:bottom-[env(safe-area-inset-bottom)] [&_.leaflet-right]:right-[env(safe-area-inset-right)]" preferCanvas>
    <RouteViewport owner={owner} start={start} destination={destination} route={route} header={header} panel={panel}
      centerRequest={centerRequest} onTileStatusChange={onTileStatusChange} />
    {start && accuracy > 0 ? <Circle center={start} radius={accuracy} interactive={false}
      pathOptions={{ color: "#2563eb", weight: 1, opacity: 0.55, fillOpacity: 0.12 }} /> : null}
    {route.length > 1 ? <>
      <Polyline positions={route} interactive={false} pathOptions={{ color: "#fff", weight: 8, opacity: 0.92 }} />
      <Polyline positions={route} interactive={false} pathOptions={{ color: "#1d4ed8", weight: 5, opacity: 0.95 }} />
    </> : null}
    {start ? <Marker position={start} icon={ORIGIN_ICON} title="Origem da rota">
      <Popup>Origem da rota</Popup>
    </Marker> : null}
    {destination ? <Marker position={destination} icon={DESTINATION_ICON} title="Destino do pedido">
      <Popup>Destino do pedido</Popup>
    </Marker> : null}
  </MapContainer>;
});

const action = "inline-flex min-h-11 items-center justify-center rounded-xl px-3 py-1 text-center text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50";
const floatingAction = "grid size-11 shrink-0 place-items-center rounded-full text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700";
const safeSides = "left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))]";

function gpsMessage(code) {
  if (code === 1) return "O acesso à localização foi negado. Confira a permissão do navegador.";
  if (code === "unsupported") return "Seu navegador não oferece acesso à localização.";
  if (code === 3 || code === "timeout") return "A localização demorou para responder. Tente novamente.";
  return "Não foi possível identificar sua localização.";
}

export default function MapinhaModal({ open, onClose, pedidoLocal, aceiteLocal, allowRoute = false, titulo = "Mapa do pedido" }) {
  const [sessionOwner] = useState(() => auth.currentUser);
  const owner = sessionOwner === auth.currentUser ? sessionOwner : null;
  const visible = Boolean(open && owner);
  const [tileStatus, setTileStatus] = useState("loading");
  const [centerRequest, setCenterRequest] = useState(0);
  const [routeResult, setRouteResult] = useState(null);
  const [routeAttempt, setRouteAttempt] = useState(0);
  const [requestedRoute, setRequestedRoute] = useState("");
  const [startLocal, setStartLocal] = useState(null);
  const [loadingStart, setLoadingStart] = useState(false);
  const [locationError, setLocationError] = useState("");
  const locationRequest = useRef(null);
  const routeTitle = useId();
  const header = useRef(null);
  const panel = useRef(null);
  const closeHandler = useRef(onClose);
  const returnButton = useRef(null);

  useEffect(() => { closeHandler.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!visible) return;
    const previous = document.body.style.overflow;
    const previousFocus = document.activeElement;
    const closeOnEscape = (event) => { if (event.key === "Escape") closeHandler.current(); };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    returnButton.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", closeOnEscape);
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [visible]);

  const [startLat, startLng] = (allowRoute && (mapPoint(aceiteLocal?.lat, aceiteLocal?.lng)
    || mapPoint(startLocal?.lat, startLocal?.lng))) || EMPTY_ROUTE;
  const [destinationLat, destinationLng] = mapPoint(pedidoLocal?.lat, pedidoLocal?.lng) || EMPTY_ROUTE;
  const start = useMemo(() => mapPoint(startLat, startLng), [startLat, startLng]);
  const destination = useMemo(() => mapPoint(destinationLat, destinationLng), [destinationLat, destinationLng]);
  const accuracy = startLat === startLocal?.lat && startLng === startLocal?.lng ? startLocal?.accuracy : undefined;

  useEffect(() => {
    if (!visible) return;
    setStartLocal(null);
    setLoadingStart(false);
    setLocationError("");
    setRequestedRoute("");
    return () => {
      locationRequest.current?.abort();
      locationRequest.current = null;
    };
  }, [visible, destination, allowRoute]);

  const routeTarget = allowRoute && OSRM_DEMO_ENABLED ? routeCoordinates(start, destination) : "";
  const routeKey = routeTarget === requestedRoute ? routeTarget : "";
  useEffect(() => {
    if (!visible || !routeKey || !owner) return;
    const resources = mapNavigation.forUser(owner);
    if (!resources) return;
    const request = resources.acquireRoute(routeKey);
    let active = true;
    const commit = (result) => {
      if (active && mapNavigation.forUser(owner) === resources) {
        setRouteResult({ owner, routeKey, routeAttempt, ...result });
      }
    };
    void request.promise.then((result) => commit(result), (error) => commit({
      error: error?.message === "map_route_cooldown" ? "cooldown" : "unavailable",
    }));
    return () => {
      active = false;
      request.release();
    };
  }, [visible, routeKey, routeAttempt, owner]);

  const currentRoute = routeResult?.owner === owner && routeResult?.routeKey === routeKey && routeResult?.routeAttempt === routeAttempt
    ? routeResult : null;

  async function usarMinhaLocalizacao() {
    if (!allowRoute || !OSRM_DEMO_ENABLED || locationRequest.current || !owner || !destination) return;
    const controller = new AbortController();
    locationRequest.current = controller;
    setLoadingStart(true);
    setLocationError("");
    const stopOnLogout = subscribeSessionEnding(owner.uid, () => controller.abort());
    const stillCurrent = () => locationRequest.current === controller && auth.currentUser === owner;
    try {
      const position = await findMapPosition(navigator.geolocation, { signal: controller.signal });
      if (!controller.signal.aborted && stillCurrent()) {
        setStartLocal(position);
        setRequestedRoute(routeCoordinates([position.lat, position.lng], destination));
      }
    } catch (error) {
      if (!controller.signal.aborted && stillCurrent()) setLocationError(gpsMessage(error?.code));
    } finally {
      stopOnLogout();
      if (stillCurrent()) {
        locationRequest.current = null;
        setLoadingStart(false);
      }
    }
  }

  const directionsUrl = allowRoute ? googleMapsUrl(start, destination) : null;
  const canFindOrigin = OSRM_DEMO_ENABLED && !start;
  const canDrawRoute = routeTarget && !routeKey;
  const routeSummary = [
    currentRoute?.distKm == null ? "" : currentRoute.distKm.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " km",
    currentRoute?.durMin == null ? "" : Math.round(currentRoute.durMin) + " min",
  ].filter(Boolean).join(" · ");
  if (!visible || typeof document === "undefined") return null;
  const modalRoot = document.getElementById("modal-root") || document.body;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby={routeTitle} data-attendance-map
      className="fixed inset-0 z-[9000] isolate h-dvh overflow-hidden bg-slate-100 text-slate-950">
      {destination ? <div className="absolute inset-0 z-0">
        <RouteMap owner={owner} start={start} destination={destination} accuracy={accuracy} route={currentRoute?.positions || EMPTY_ROUTE}
          header={header} panel={panel} centerRequest={centerRequest} onTileStatusChange={setTileStatus} />
      </div> : <div className="grid h-full place-items-center p-6">
        <p role="status" className="max-w-xs text-center text-sm text-slate-700">A localização deste pedido ainda não está disponível.</p>
      </div>}

      <div ref={header} className={safeSides + " pointer-events-none absolute top-[max(0.75rem,env(safe-area-inset-top))] z-10 mx-auto max-w-lg"}>
        <header className="pointer-events-auto flex min-h-12 items-center gap-2 rounded-full border border-slate-200 bg-white px-1 shadow-sm">
          <button ref={returnButton} type="button" className={floatingAction} onClick={onClose} aria-label="Voltar">
            <AccountIcon name="back" />
          </button>
          <h2 id={routeTitle} className="min-w-0 flex-1 truncate text-sm font-extrabold sm:text-base">{titulo}</h2>
          {destination ? <button type="button" className={floatingAction} onClick={() => setCenterRequest((value) => value + 1)}
            aria-label="Centralizar mapa" title="Centralizar mapa">
            <svg className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" />
              <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
            </svg>
          </button> : null}
        </header>
        <div className="pointer-events-auto mt-2">
          <MapTileFeedback status={tileStatus} />
        </div>
      </div>

      {destination ? <section ref={panel} aria-label={allowRoute ? "Rota do atendimento" : "Localização aproximada"}
        className={safeSides + " absolute bottom-[calc(1.5rem+env(safe-area-inset-bottom))] z-10 mx-auto max-h-[min(43dvh,18rem)] max-w-lg overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white px-3 py-2 shadow-sm sm:px-4 sm:py-3"}>
        <div className="flex min-h-8 items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold">{allowRoute ? "Rota do atendimento" : "Localização aproximada"}</h3>
          {routeSummary ? <p className="text-right text-sm font-extrabold text-blue-800">{routeSummary}</p> : null}
        </div>
        {currentRoute?.positions ? <p className="mb-2 text-xs text-slate-600">
          Rota por <a href="https://project-osrm.org/" className="underline">OSRM</a>
          {" · "}<a href="https://www.openstreetmap.org/fixthemap" className="underline">Corrigir o mapa</a>
        </p> : null}
        {routeKey && !currentRoute ? <p role="status" className="mb-2 text-sm text-slate-600">Calculando rota…</p> : null}
        {currentRoute?.error ? (
          <div className="mb-2 flex flex-wrap items-center gap-x-2 text-sm text-amber-950">
            <p role="status">{currentRoute.error === "cooldown" ? "Aguarde um instante antes de traçar outra rota." : "Não foi possível carregar a rota."}</p>
            <button type="button" className="min-h-10 font-bold underline" onClick={() => setRouteAttempt((value) => value + 1)}>
              Tentar novamente
            </button>
          </div>
        ) : null}
        {locationError ? <p role="status" className="mb-2 text-sm text-rose-800">{locationError}</p> : null}
        {allowRoute && OSRM_DEMO_ENABLED && !routeKey ? <p className="mb-2 text-xs text-slate-600">
          Ao traçar a rota, os pontos são enviados ao serviço OSRM para calcular o trajeto.
        </p> : null}
        {directionsUrl ? <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {canFindOrigin || canDrawRoute ? <button type="button" className={action + " bg-blue-700 text-white hover:bg-blue-800"}
            disabled={loadingStart} onClick={canFindOrigin ? usarMinhaLocalizacao : () => setRequestedRoute(routeTarget)}>
            {canFindOrigin ? (loadingStart ? "Consultando localização…" : "Traçar rota da minha localização") : "Traçar rota no mapa"}
          </button> : null}
          <a href={directionsUrl} target="_blank" rel="noreferrer"
            className={action + " text-blue-800 hover:bg-blue-50"}>Abrir rota no Google Maps</a>
        </div> : null}
      </section> : null}
    </div>,
    modalRoot,
  );
}

function googleMapsUrl(origin, destination) {
  if (!destination) return null;
  const originParameter = origin ? "&origin=" + origin.join(",") : "";
  return "https://www.google.com/maps/dir/?api=1&destination=" + destination.join(",")
    + originParameter + "&travelmode=driving";
}

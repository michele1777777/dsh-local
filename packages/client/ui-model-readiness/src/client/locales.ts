/** Copy of the local model readiness line above the composer. */
/** English readiness copy. */
export const en = {
  loading: 'Loading model…',
  mismatchRoute: 'The server at {host} serves {served} (route {route}), not {expected}. Pick it with /model or load {provider}.',
  mismatchServed: 'The server at {host} serves {served}, not {expected}. If it is the same model, add "served: {id}" to the {provider} route in ~/.dsh/cordis.patch.yml, then restart dsh.',
  noModelId: 'no model id',
  unreachable: 'The server at {host} does not answer (stopped or still starting).',
  refused: 'The server at {host} refused the model check (HTTP {status}).',
} as const
/** Locale keys of the readiness line. */
export type ModelReadinessKey = keyof typeof en
/** Chinese readiness copy. */
export const zh: Record<ModelReadinessKey, string> = {
  loading: '正在加载模型…',
  mismatchRoute: '{host} 上的服务器正在提供 {served}(路由 {route}),而不是 {expected}。请用 /model 选择它,或加载 {provider}。',
  mismatchServed: '{host} 上的服务器正在提供 {served},而不是 {expected}。如果是同一个模型,请在 ~/.dsh/cordis.patch.yml 的 {provider} 路由中添加 "served: {id}",然后重启 dsh。',
  noModelId: '无模型 id',
  unreachable: '{host} 上的服务器没有响应(已停止或仍在启动)。',
  refused: '{host} 上的服务器拒绝了模型检查(HTTP {status})。',
}
/** Japanese readiness copy. */
export const ja: Record<ModelReadinessKey, string> = {
  loading: 'モデルを読み込み中…',
  mismatchRoute: '{host} のサーバーは {expected} ではなく {served}(ルート {route})を提供しています。/model で選ぶか、{provider} を読み込んでください。',
  mismatchServed: '{host} のサーバーは {expected} ではなく {served} を提供しています。同じモデルなら、~/.dsh/cordis.patch.yml の {provider} ルートに "served: {id}" を追加し、dsh を再起動してください。',
  noModelId: 'モデル id なし',
  unreachable: '{host} のサーバーが応答しません(停止中または起動中)。',
  refused: '{host} のサーバーがモデルの確認を拒否しました(HTTP {status})。',
}
/** Spanish readiness copy. */
export const es: Record<ModelReadinessKey, string> = {
  loading: 'Cargando el modelo…',
  mismatchRoute: 'El servidor en {host} sirve {served} (ruta {route}), no {expected}. Elígelo con /model o carga {provider}.',
  mismatchServed: 'El servidor en {host} sirve {served}, no {expected}. Si es el mismo modelo, añade "served: {id}" a la ruta {provider} en ~/.dsh/cordis.patch.yml y reinicia dsh.',
  noModelId: 'ningún id de modelo',
  unreachable: 'El servidor en {host} no responde (detenido o todavía arrancando).',
  refused: 'El servidor en {host} rechazó la comprobación del modelo (HTTP {status}).',
}
/** French readiness copy. */
export const fr: Record<ModelReadinessKey, string> = {
  loading: 'Chargement du modèle…',
  mismatchRoute: 'Le serveur sur {host} sert {served} (route {route}), pas {expected}. Choisissez-le avec /model ou chargez {provider}.',
  mismatchServed: 'Le serveur sur {host} sert {served}, pas {expected}. S’il s’agit du même modèle, ajoutez "served: {id}" à la route {provider} dans ~/.dsh/cordis.patch.yml, puis redémarrez dsh.',
  noModelId: 'aucun id de modèle',
  unreachable: 'Le serveur sur {host} ne répond pas (arrêté ou encore en démarrage).',
  refused: 'Le serveur sur {host} a refusé la vérification du modèle (HTTP {status}).',
}
/** German readiness copy. */
export const de: Record<ModelReadinessKey, string> = {
  loading: 'Modell wird geladen…',
  mismatchRoute: 'Der Server unter {host} stellt {served} bereit (Route {route}), nicht {expected}. Wähle es mit /model oder lade {provider}.',
  mismatchServed: 'Der Server unter {host} stellt {served} bereit, nicht {expected}. Ist es dasselbe Modell, füge "served: {id}" zur Route {provider} in ~/.dsh/cordis.patch.yml hinzu und starte dsh neu.',
  noModelId: 'keine Modell-ID',
  unreachable: 'Der Server unter {host} antwortet nicht (gestoppt oder startet noch).',
  refused: 'Der Server unter {host} hat die Modellprüfung abgelehnt (HTTP {status}).',
}
/** Russian readiness copy. */
export const ru: Record<ModelReadinessKey, string> = {
  loading: 'Загрузка модели…',
  mismatchRoute: 'Сервер {host} обслуживает {served} (маршрут {route}), а не {expected}. Выберите его через /model или загрузите {provider}.',
  mismatchServed: 'Сервер {host} обслуживает {served}, а не {expected}. Если это та же модель, добавьте "served: {id}" в маршрут {provider} в ~/.dsh/cordis.patch.yml и перезапустите dsh.',
  noModelId: 'нет id модели',
  unreachable: 'Сервер {host} не отвечает (остановлен или ещё запускается).',
  refused: 'Сервер {host} отклонил проверку модели (HTTP {status}).',
}
/** Portuguese readiness copy. */
export const pt: Record<ModelReadinessKey, string> = {
  loading: 'Carregando o modelo…',
  mismatchRoute: 'O servidor em {host} serve {served} (rota {route}), não {expected}. Escolha-o com /model ou carregue {provider}.',
  mismatchServed: 'O servidor em {host} serve {served}, não {expected}. Se for o mesmo modelo, adicione "served: {id}" à rota {provider} em ~/.dsh/cordis.patch.yml e reinicie o dsh.',
  noModelId: 'nenhum id de modelo',
  unreachable: 'O servidor em {host} não responde (parado ou ainda iniciando).',
  refused: 'O servidor em {host} recusou a verificação do modelo (HTTP {status}).',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'model-readiness': ModelReadinessKey }
}

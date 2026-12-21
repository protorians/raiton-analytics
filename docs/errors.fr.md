# Catalogue d'erreurs

[English](./errors.md) | **Français**

Toutes les erreurs publiques sont des instances de `AnalyticsError` avec un `code` stable, un `status` HTTP, un `message` par défaut en français, des `details` optionnels et un `docsUrl` ancré. Les clients doivent brancher sur `code`, jamais sur le message.

| Code | HTTP | Signification |
|---|---|---|
| `ANALYTICS_CONFIG_INVALID` | 500 | Configuration ou liste de schémas invalide ; `details.issues` nomme les champs. |
| `ANALYTICS_CAPABILITY_UNKNOWN` | 500 | Nom, alias ou code de capacité inconnu. |
| `ANALYTICS_CAPABILITY_DEPENDENCY` | 500 | Une capacité requise n'est pas active. |
| `ANALYTICS_CAPABILITY_DISABLED` | 403 | La capacité est désactivée sur cette installation. |
| `ANALYTICS_SECRET_MISSING` | 500 | Secret de signature/chiffrement requis absent de l'environnement. |
| `ANALYTICS_ADAPTER_MISSING` | 500 | Aucun adaptateur de persistance configuré ou runtime non monté. |
| `ANALYTICS_ADAPTER_INCOMPLETE` | 500 | L'adaptateur manque des opérations ou capacités actives ; `details.missing` les liste. |
| `ANALYTICS_SCHEMA_INVALID` | 422 | Définition de schéma d'événement invalide. |
| `ANALYTICS_SCHEMA_NOT_FOUND` | 404 | Aucun schéma déclaré ne correspond lorsque les schémas sont requis. |
| `ANALYTICS_SCHEMA_CONFLICT` | 409 | Un schéma nom/version existe déjà avec une définition différente. |
| `ANALYTICS_EVENT_INVALID` | 422 | Enveloppe ou propriétés d'événement mal formées. |
| `ANALYTICS_EVENT_SCHEMA_INVALID` | 422 | Les propriétés violent le schéma déclaré (requis/type/énumération/champs additionnels). |
| `ANALYTICS_EVENT_CLOCK_SKEW` | 422 | Horodatage hors tolérance d'horloge avec politique `reject`. |
| `ANALYTICS_EVENT_TOO_LARGE` | 413 | L'événement dépasse `ingestion.maxEventBytes`. |
| `ANALYTICS_CONSENT_REQUIRED` | 403 | Consentement explicite manquant pour l'ingestion ou l'export. |
| `ANALYTICS_CONSENT_WITHDRAWN` | 403 | Consentement retiré ; ingestion/export bloqué. |
| `ANALYTICS_SUBJECT_DELETED` | 403 | Le sujet a été supprimé ou anonymisé. |
| `ANALYTICS_IDENTITY_NOT_FOUND` | 404 | Identité introuvable dans le périmètre tenant/organisation courant. |
| `ANALYTICS_IDENTITY_CONFLICT` | 409 | L'alias entre en conflit avec une association utilisateur existante. |
| `ANALYTICS_SESSION_NOT_FOUND` | 404 | Session introuvable dans le périmètre. |
| `ANALYTICS_FUNNEL_INVALID` | 422 | Définition ou requête de funnel invalide. |
| `ANALYTICS_FUNNEL_NOT_FOUND` | 404 | Funnel introuvable dans le périmètre. |
| `ANALYTICS_RETENTION_INVALID` | 422 | Période, nombre de périodes ou plage de dates invalide. |
| `ANALYTICS_COHORT_INVALID` | 422 | Critères, quota ou taux d'échantillonnage de cohorte invalides. |
| `ANALYTICS_COHORT_NOT_FOUND` | 404 | Cohorte introuvable dans le périmètre. |
| `ANALYTICS_SEGMENT_INVALID` | 422 | Règles de segment invalides. |
| `ANALYTICS_SEGMENT_NOT_FOUND` | 404 | Segment introuvable dans le périmètre. |
| `ANALYTICS_DESTINATION_INVALID` | 422 | Type, mapping ou configuration de destination invalides. |
| `ANALYTICS_DESTINATION_NOT_FOUND` | 404 | Destination introuvable dans le périmètre. |
| `ANALYTICS_DESTINATION_DISABLED` | 409 | La destination est désactivée et ne peut recevoir d'export. |
| `ANALYTICS_DESTINATION_UNAVAILABLE` | 503 | Aucun transport/fournisseur n'est disponible pour ce type de destination. |
| `ANALYTICS_PII_BLOCKED` | 422 | Le mapping inclut une PII non autorisée. |
| `ANALYTICS_EXPORT_FAILED` | 502 | Export échoué après retries ; `details.deliveryLog` expose tentatives/erreur. |
| `ANALYTICS_QUOTA_EXCEEDED` | 429 | Quota atteint ; `details.dimension`, `limit` et `current` sont renseignés. |
| `ANALYTICS_TENANT_FORBIDDEN` | 403 | Le mode multi-tenant exige un tenant résolu côté serveur. |
| `ANALYTICS_PERMISSION_DENIED` | 403 | Refus d'authentification/autorisation. |
| `ANALYTICS_RATE_LIMITED` | 429 | Limite de débit dépassée. |
| `ANALYTICS_VALIDATION_FAILED` | 422 | Échec générique de validation de requête. |
| `ANALYTICS_IDEMPOTENCY_CONFLICT` | 409 | Opération idempotente en conflit avec l'état/la configuration existante. |
| `ANALYTICS_NOT_IMPLEMENTED` | 501 | Opération non implémentée. |

## Pistes de remédiation

- Configuration : corrigez les champs de `details.issues`, puis exécutez `raiton analytics doctor`.
- Capacités : activez la dépendance ou retirez la capacité dépendante dans `raiton-analytics.config.json`.
- Secrets : définissez les variables d'environnement de `details.missing` (`ANALYTICS_SIGNING_KEY`, `ANALYTICS_ENCRYPTION_KEY` par défaut).
- Adaptateur : implémentez chaque opération de `details.missing` ou régénérez avec `raiton analytics generate`.
- Consentement : enregistrez le consentement via `POST /analytics/consents` avant de rejouer ingestion/export.
- Migrations : exécutez `raiton analytics generate --orm <orm>` ; le diagnostic de production n'applique jamais automatiquement les migrations.

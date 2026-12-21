/** KIORLY_I18N_FR_ES (W2-PH-WEB): French (vous) and Spanish (usted) wording, MACHINE_DRAFT, shown only when the org flags pharmacy.i18n_fr / pharmacy.i18n_es are ON. Same keys and placeholders as the English source; T3 keys are held at runtime (lib/i18n-critical.ts). Pure data, no imports. */
export const SETUP_FR = {
  "title": "Bienvenue : configuration rapide",
  "subtitle": "Terminez ces étapes pour commencer à travailler. Chacune ouvre l’écran exact et se coche toute seule une fois terminée.",
  "subtitleDone": "Tout est configuré.",
  "expand": "Afficher les étapes",
  "collapse": "Masquer les étapes",
  "progress": "Avancement de la configuration",
  "progressCount": "{{done}} sur {{total}} terminées · {{percent}} %",
  "aggregate": "{{done}} sur {{total}}",
  "showEntities": "Afficher {{count}}",
  "hideEntities": "Masquer la liste",
  "start": "Commencer",
  "open": "Ouvrir",
  "done": "Terminé",
  "skipped": "Ignoré",
  "skip": "Ignorer",
  "optional": "facultatif",
  "askOwner": "Demandez au propriétaire.",
  "whoCan": "Peut être fait par : {{roles}}.",
  "autoDetect": "Détecté automatiquement à partir de vos données, sans rien à cocher.",
  "completeTitle": "Tout est prêt",
  "completeBody": "Votre organisation est entièrement configurée. Vous pouvez revenir sur n’importe quel écran depuis le menu à tout moment.",
  "dismiss": "Fermer",
  "bar": {
    "region": "Configuration rapide",
    "stepOf": "Étape {{n}} sur {{total}}",
    "back": "Retour à la liste",
    "skipForNow": "Ignorer pour l’instant",
    "doneReturning": "Terminé. Retour à la liste...",
    "alreadyDone": "Cette étape est déjà terminée."
  },
  "steps": {
    "branch_licence": "Ajouter la licence et l’adresse de la pharmacie",
    "pharmacist_licence": "Ajouter un pharmacien titulaire d’une licence de l’ordre",
    "drug_prices": "Définir vos prix de vente",
    "first_stock": "Recevoir votre premier stock",
    "invite_staff": "Ajouter un membre de l’équipe",
    "receipt_settings": "Configurer votre reçu",
    "first_sale": "Faire votre première vente",
    "connect_kiorly": "Se connecter à Kiorly"
  },
  "why": {
    "branch_licence": "Le numéro de licence et l’adresse sont imprimés sur les reçus et les étiquettes.",
    "pharmacist_licence": "Les ordonnances ne peuvent être validées que par un pharmacien diplômé.",
    "drug_prices": "Fixez le prix des médicaments que vous vendez dans le catalogue des prix.",
    "first_stock": "Réceptionnez du stock sur le site pour qu’il puisse être vendu.",
    "invite_staff": "Ajoutez un caissier, un assistant ou un autre pharmacien.",
    "receipt_settings": "Texte d’en-tête et de pied de page des reçus imprimés.",
    "first_sale": "Enregistrez une vente au comptoir.",
    "connect_kiorly": "Facultatif. Permettez aux patients de vous trouver et de commander chez vous sur Kiorly."
  },
  "roles": {
    "OWNER": "Propriétaire",
    "PHARMACIST": "Pharmacien",
    "CASHIER": "Caissier",
    "BRANCH_MANAGER": "Responsable de site",
    "CHAIN_OPS": "Opérations de la chaîne",
    "ASSISTANT": "Assistant"
  }
} as const;

export const SETUP_ES = {
  "title": "Bienvenido: configuración rápida",
  "subtitle": "Complete estos pasos para empezar a trabajar. Cada uno abre la pantalla exacta y se marca solo cuando termina.",
  "subtitleDone": "Todo está configurado.",
  "expand": "Mostrar los pasos",
  "collapse": "Ocultar los pasos",
  "progress": "Avance de la configuración",
  "progressCount": "{{done}} de {{total}} completados · {{percent}} %",
  "aggregate": "{{done}} de {{total}}",
  "showEntities": "Mostrar {{count}}",
  "hideEntities": "Ocultar la lista",
  "start": "Comenzar",
  "open": "Abrir",
  "done": "Hecho",
  "skipped": "Omitido",
  "skip": "Omitir",
  "optional": "opcional",
  "askOwner": "Pregunte al propietario.",
  "whoCan": "Pueden hacerlo: {{roles}}.",
  "autoDetect": "Se detecta automáticamente a partir de sus datos; no hace falta marcarlo.",
  "completeTitle": "Todo listo",
  "completeBody": "Su organización está completamente configurada. Puede volver a cualquier pantalla desde el menú en cualquier momento.",
  "dismiss": "Cerrar",
  "bar": {
    "region": "Configuración rápida",
    "stepOf": "Paso {{n}} de {{total}}",
    "back": "Volver a la lista",
    "skipForNow": "Omitir por ahora",
    "doneReturning": "Hecho. Volviendo a la lista...",
    "alreadyDone": "Este paso ya está hecho."
  },
  "steps": {
    "branch_licence": "Agregar la licencia y la dirección de la farmacia",
    "pharmacist_licence": "Agregar un farmacéutico con licencia del colegio",
    "drug_prices": "Definir sus precios de venta",
    "first_stock": "Recibir sus primeras existencias",
    "invite_staff": "Agregar a un miembro del equipo",
    "receipt_settings": "Configurar su recibo",
    "first_sale": "Hacer su primera venta",
    "connect_kiorly": "Conectar con Kiorly"
  },
  "why": {
    "branch_licence": "El número de licencia y la dirección se imprimen en los recibos y las etiquetas.",
    "pharmacist_licence": "Las recetas solo pueden ser aprobadas por un farmacéutico con licencia.",
    "drug_prices": "Fije el precio de los medicamentos que vende en el catálogo de precios.",
    "first_stock": "Reciba existencias en la sucursal para poder venderlas.",
    "invite_staff": "Agregue a un cajero, un asistente u otro farmacéutico.",
    "receipt_settings": "Texto de encabezado y pie de los recibos impresos.",
    "first_sale": "Registre una venta en el mostrador.",
    "connect_kiorly": "Opcional. Permita que los pacientes lo encuentren y le hagan pedidos en Kiorly."
  },
  "roles": {
    "OWNER": "Propietario",
    "PHARMACIST": "Farmacéutico",
    "CASHIER": "Cajero",
    "BRANCH_MANAGER": "Gerente de sucursal",
    "CHAIN_OPS": "Operaciones de cadena",
    "ASSISTANT": "Asistente"
  }
} as const;

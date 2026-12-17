---
guideId: p-pos-offline-uncertain
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, assistant, manager]
lastVerified: origin/main@879d419
---

# Conexión perdida en caja y qué hacer cuando el estado de un pago no está claro

## 1. Objetivo

- Quién: Cajero o asistente; un responsable resuelve los conflictos sin conexión.
- Resultado: Las ventas en efectivo sin conexión se guardan en el dispositivo y se envían al volver la conexión; ninguna venta se registra dos veces.

## 2. Dónde empezar

- Ruta: Punto de venta
- Acceso directo: `/pos`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- La venta sin conexión usa el catálogo ya cargado. Si está vacío, un aviso lo indica: conéctese una vez para cargarlo.
- Solo efectivo o crédito del cliente se aceptan sin conexión. Cualquier otro método se rechaza.

## 4. Pasos

1. Revise **Modo sin conexión**. Cuando cae la conexión, la caja muestra el aviso sin conexión y sigue con el catálogo cargado.
2. Seleccione **Completar la venta**. Cobre solo en efectivo. El mensaje **Guardada sin conexión** confirma que la venta se guardó en el dispositivo: **Sin conexión. La venta se guarda en este dispositivo y se sincronizará automáticamente.** _(se aplica si: `perm:pos.sell`)_
3. Seleccione **Sincronizar {{count}} en cola**. Al volver la conexión la cola se envía sola; seleccione este botón para enviarla ahora. _(se aplica si: `perm:pos.shift`)_
4. Seleccione **Ventas**. Antes de volver a cobrar una venta que falló o se colgó, abra la lista de ventas y busque el recibo del cliente. Si figura, está registrada: no la repita. _(se aplica si: `any(perm:pos.shift | perm:pos.cash_drawer)`)_
5. Seleccione **Conflictos sin conexión**. Un responsable revisa las ventas sin conexión que no pudieron aplicarse (p. ej. lote retirado entre tanto) y elige **Aplicar con aprobación** o **Descartar**. _(se aplica si: `perm:pos.shift AND perm:pos.refund_approve`)_

## 5. Qué puede variar en su caso

- **Tarjeta o monedero sin conexión** (`perm:pos.sell`): La caja muestra: **Sin conexión solo se acepta efectivo o crédito del cliente.** Espere la conexión o cobre en efectivo.
- **No es responsable** (`!perm:pos.refund_approve`): No se muestra **Conflictos sin conexión**. Avise al responsable cuando una sincronización indique ventas por revisar.

## 6. Qué debe ver si salió bien

Tras la sincronización un mensaje indica cuántas ventas se aplicaron y cuántas requieren revisión. Las aplicadas aparecen en la lista con su número de recibo.

## 7. Corregir, cancelar o revertir

- Una venta en cola que nunca ocurrió puede descartarla un responsable en **Conflictos sin conexión**. No se mueve stock ni se registra dinero.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **No se pudo comprobar si hay un turno abierto.** | La caja no pudo comprobar el turno, normalmente por la conexión. | Use el botón de reintentar cuando vuelva la conexión. No abra un segundo turno. |
| El estado del pago con tarjeta no está claro | Esta caja no se comunica con un terminal de tarjeta y no puede saber si el terminal cobró al cliente. | Revise primero el ticket o app del terminal y la lista de ventas. Nunca pida pagar de nuevo antes de comprobar ambos. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-pos-sale`, `p-shift-close`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.

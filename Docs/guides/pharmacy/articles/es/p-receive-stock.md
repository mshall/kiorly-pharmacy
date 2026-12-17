---
guideId: p-receive-stock
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT
riskTier: OPERATIONAL
personas: [assistant, pharmacist, manager]
lastVerified: origin/main@879d419
---

# Recibir una entrega: lotes, caducidad, cadena de frío y factura del proveedor

## 1. Objetivo

- Quién: Asistente, farmacéutico o responsable con permiso de recepción.
- Resultado: Cada línea se convierte en un lote con caducidad y coste en stock, vinculada a la orden de compra o marcada como recepción directa.

## 2. Dónde empezar

- Ruta: Recepción
- Acceso directo: `/receiving`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Tenga el albarán o factura y los envases a mano.

## 4. Pasos

1. Seleccione **Recepción**.
2. Elija **Proveedor**. Para mercancía pedida antes elija **Orden de compra**; si no, **Recepción directa (sin orden de compra)**. _(se aplica si: `perm:inventory.receive`)_
3. Complete **Supplier invoice no.**. Añada **Invoice total** para que la pantalla muestre **Diferencia de la factura**. _(se aplica si: `perm:inventory.receive`)_
4. Complete **Escanear código de barras (GS1)**. Escanee cada envase o use **O busque un producto**. _(se aplica si: `perm:inventory.receive`)_
5. Complete **Lote**. En cada línea compare **Lote**, **Vencimiento**, **Cant.** y **Costo unitario** con el envase. _(se aplica si: `perm:inventory.receive`)_
6. Complete **Temperatura (°C)**. Solo para cadena de frío: indique la temperatura medida en la entrega. _(se aplica si: `perm:inventory.receive AND state:line=COLD_CHAIN`)_
7. Seleccione **Confirmar la recepción**. El botón espera hasta **Listo para recibir**. _(se aplica si: `perm:inventory.receive`)_

## 5. Qué puede variar en su caso

- **Entrega dividida** (`state:invoice=ALREADY_RECEIVED`): Si la mercancía de una factura llega en partes, complete **Entrega parcial: ¿por qué se vuelve a recibir esta factura?**. Si no, se rechaza repetir el número de factura.
- **Cadena de frío** (`state:line=COLD_CHAIN`): Una lectura fuera de 2–8 °C pone el lote en cuarentena.

## 6. Qué debe ver si salió bien

Aparece «Stock recibido» y la lista se vacía para la siguiente entrega. Los lotes nuevos aparecen en Inventario con su caducidad.

## 7. Corregir, cancelar o revertir

- Antes de confirmar, quite la línea errónea. Después, una cantidad errónea se corrige con un ajuste de stock con motivo (vea la guía de alertas); una entrega dañada o equivocada vuelve con una devolución al proveedor.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| Este número de factura del proveedor ya se recibió | Una factura duplicada se bloquea para no recibir dos veces. | Revise primero la recepción anterior. Use el motivo de entrega dividida solo si la mercancía llega realmente en partes. |
| **{{count}} línea(s) necesitan datos** | A una línea le falta lote, caducidad, coste o temperatura. | Complete los datos faltantes en las líneas señaladas. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-stock-alerts`, `p-purchasing`, `p-barcode-scan`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> Estas etiquetas se muestran en inglés en pantalla (texto pendiente de revisión nativa): "Supplier invoice no."

---
guideId: p-pos-receipt-return
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, manager]
lastVerified: origin/main@879d419
---

# Reimprimir un recibo y luego devolver, cambiar o anular una venta

## 1. Objetivo

- Quién: Cajero para reimpresiones; devolución, cambio y anulación requieren aprobación de un responsable.
- Resultado: El recibo se imprime desde el navegador o la venta se corrige con una devolución, cambio o anulación registrados.

## 2. Dónde empezar

- Ruta: Punto de venta › Ventas
- Acceso directo: `/pos`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- La venta está en la lista del turno actual. La aplicación no tiene pantalla de configuración de impresora: se imprime con el diálogo del navegador, donde elige la impresora de recibos.

## 4. Pasos

1. Seleccione **Punto de venta**.
2. Seleccione **Print receipt**. En la fila de la venta. Se abre el diálogo de impresión del navegador: elija la impresora e imprima.
3. Seleccione **Imprimir el recibo (80 mm)**. Justo tras una venta también puede usar **Imprimir el recibo (80 mm)** o **Imprimir la factura A4** en la ventana final.
4. Seleccione **Devolución**. Elija los artículos devueltos. Se pide aprobación de un responsable. _(se aplica si: `perm:pos.sell`)_
5. Seleccione **Cambio**. _(se aplica si: `perm:pos.sell`)_
6. Seleccione **Anular**. Se anula toda la venta y cada artículo vuelve al stock. Confirme con **Anular la venta**. _(se aplica si: `perm:pos.sell`)_

## 5. Qué puede variar en su caso

- **Aprobación de un responsable** (`!perm:pos.refund_approve`): **Returns and voids need manager approval.** Un responsable introduce su correo y contraseña en la ventana **Aprobación del gerente**; si ya inició sesión no hace falta.
- **Devuelta parcialmente** (`state:sale=PARTIALLY_RETURNED`): La venta muestra **Devuelta parcialmente** y no puede anularse completa.

## 6. Qué debe ver si salió bien

Una reimpresión abre el diálogo con el recibo. Una devolución, cambio o anulación muestra «Guardado» y cambia el estado de la venta.

## 7. Corregir, cancelar o revertir

- Una anulación o devolución no se deshace desde esta pantalla. Si fue un error, registre una venta nueva con los mismos artículos y avise al responsable para dejarlo explicado.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| No se imprime nada | El navegador bloqueó la ventana de impresión o no hay impresora elegida. | Permita ventanas emergentes en este sitio, elija la impresora en el diálogo e inténtelo de nuevo. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-pos-sale`, `p-shift-close`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> Estas etiquetas se muestran en inglés en pantalla (texto pendiente de revisión nativa): "Print receipt"

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.

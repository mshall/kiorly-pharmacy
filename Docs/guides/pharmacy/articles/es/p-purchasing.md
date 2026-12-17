---
guideId: p-purchasing
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: OPERATIONAL_FINANCIAL
personas: [manager, chain_ops]
lastVerified: origin/main@879d419
---

# Reabastecer a proveedores: sugerencias, órdenes de compra, cotejo de recepción y devoluciones

## 1. Objetivo

- Quién: Responsable o compras con permiso de órdenes de compra; aprobar cambios del proveedor requiere permiso de aprobación.
- Resultado: Se crean órdenes de compra desde las sugerencias de stock bajo, se envían al proveedor, se reciben en stock y se coteja con la factura.

## 2. Dónde empezar

- Ruta: Compras › Sugerencias de reposición
- Acceso directo: `/purchasing`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Existen proveedores (añádalos en Proveedores). Los niveles mín./máx. por producto generan las sugerencias.

## 4. Pasos

1. Seleccione **Compras**.
2. Seleccione **Sugerencias de reposición**. _(se aplica si: `perm:po.write`)_
3. Seleccione **Seleccionar todas las sugerencias**. O marque solo las sugerencias deseadas. **Definir mín./máx. de un producto** cambia el mín. y máx. de un producto. _(se aplica si: `perm:po.write`)_
4. Seleccione **Crear las órdenes de compra**. _(se aplica si: `perm:po.write`)_
5. Seleccione **Órdenes de compra**. Abra la lista de órdenes de compra y envíe con **Enviar por WhatsApp** o **Enviar por correo electrónico**. _(se aplica si: `perm:po.write`)_
6. Seleccione **Aprobar los cambios**. Si el proveedor propuso cambios por su enlace, apruébelos o rechácelos aquí. _(se aplica si: `perm:po.approve AND flag:pharmacy.supplier_order_link`)_
7. Seleccione **Recepción**. Reciba la mercancía contra la orden (vea la guía de recepción). _(se aplica si: `perm:inventory.receive`)_
8. Seleccione **Conciliación de tres vías**. Compare pedido, recibido y facturado. Si difieren, **Aceptar la diferencia** exige un motivo escrito que va al registro de auditoría. _(se aplica si: `perm:po.write`)_
9. Seleccione **Devolución al proveedor**. Para devolver mercancía: en Inventario abra el lote e indique un motivo. Las devoluciones figuran en **Devoluciones a proveedores**. _(se aplica si: `perm:inventory.adjust`)_

## 5. Qué puede variar en su caso

- **Plan básico** (`state:plan=LITE`): **Las órdenes de compra, el crédito de proveedores y la reposición automática forman parte del plan Pro. Los retiros del mercado y la recepción siempre están disponibles.**
- **Enlace de proveedor desactivado** (`!flag:pharmacy.supplier_order_link`): **Los enlaces de pedido a proveedores están desactivados para esta farmacia (pharmacy.supplier_order_link).**

## 6. Qué debe ver si salió bien

Aparece «Órdenes de compra creadas» y cada orden figura con su estado (borrador, enviada, parcialmente recibida, recibida).

## 7. Corregir, cancelar o revertir

- Una orden en borrador se cancela desde su fila. En una enviada, el enlace del proveedor se retira con **Retirar el enlace** (motivo obligatorio) y se envía uno nuevo.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **Nada requiere reposición** | Todos los productos superan su mínimo. | Nada que pedir. Revise los mínimos si esperaba sugerencias. |
| **Las cifras no cuadran** | Difieren cantidades o precios entre pedido, recepción y factura. | Revise entrega y factura con el proveedor antes de aceptar la diferencia. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-receive-stock`, `p-transfers`, `p-stock-alerts`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.

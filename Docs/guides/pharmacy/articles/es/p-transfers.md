---
guideId: p-transfers
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT
riskTier: OPERATIONAL
personas: [manager, chain_ops]
lastVerified: origin/main@879d419
---

# Transferir stock entre sucursales

## 1. Objetivo

- Quién: Responsable u operaciones de cadena con permiso de traspaso.
- Resultado: El stock pasa de una sucursal a otra por lote, en dos pasos: envío y recepción.

## 2. Dónde empezar

- Ruta: Inventario › Transferencias
- Acceso directo: `/inventory`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Su farmacia está en el plan Cadena: si no, la pantalla indica que los traspasos lo requieren.

## 4. Pasos

1. Seleccione **Inventario**.
2. Seleccione **Transferencias**. _(se aplica si: `perm:inventory.transfer`)_
3. Seleccione **Nueva transferencia**. _(se aplica si: `perm:inventory.transfer`)_
4. Elija **Sucursal de destino**. _(se aplica si: `perm:inventory.transfer`)_
5. Elija **Elegir un lote**. Elija cada lote y una cantidad entera hasta lo disponible. _(se aplica si: `perm:inventory.transfer`)_
6. Seleccione **Despachar**. En la sucursal de origen, cuando sale la mercancía. _(se aplica si: `perm:inventory.transfer AND state:transfer=REQUESTED`)_
7. Seleccione **Recibir**. En destino, tras comprobar lotes y cantidades. _(se aplica si: `perm:inventory.transfer AND state:transfer=IN_TRANSIT`)_

## 5. Qué puede variar en su caso

- **Sin plan Cadena** (`state:plan!=CHAIN`): **Las transferencias entre sucursales requieren el plan Cadena.**
- **Medicamento controlado** (`state:lot=CONTROLLED`): **Medicamento controlado: un segundo miembro del equipo debe refrendar.**

## 6. Qué debe ver si salió bien

El traspaso pasa de solicitado a en tránsito y recibido en su fila; el stock aparece en destino solo tras recibirlo.

## 7. Corregir, cancelar o revertir

- Mientras solo esté solicitado, cancélelo con **Cancelar** y confirme **Cancelar la transferencia**: la solicitud se cierra sin mover stock.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **Ingrese un número entero de 1 a {{max}}.** | La cantidad no es un entero dentro de lo disponible. | Indique una cantidad dentro del límite indicado. |
| **Este lote ya está en otra línea.** | El mismo lote está en dos líneas. | Deje una línea por lote. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-purchasing`, `p-stock-count`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

---
guideId: p-stock-alerts
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_SAFETY_STOCK
personas: [pharmacist, manager]
lastVerified: origin/main@879d419
---

# Vigilar caducidad y stock bajo, poner un lote en cuarentena, dar de baja e ingresar una retirada

## 1. Objetivo

- Quién: Farmacéutico o responsable. Cuarentena y baja requieren su permiso; una retirada requiere el permiso de retiradas.
- Resultado: Los lotes caducados o retirados se bloquean para venta y dispensación y las acciones quedan registradas.

## 2. Dónde empezar

- Ruta: Inventario
- Acceso directo: `/inventory`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- Las alertas también llegan a Notificaciones para los roles que pueden leerlas.

## 4. Pasos

1. Seleccione **Inventario**.
2. Seleccione **Vencimientos**. Los lotes se agrupan por cercanía a caducidad (**En menos de 30 días**, **31–60 días**, **61–90 días**, **Vencidos**). La página ofrece **Solo por debajo del mínimo** para artículos bajo el mínimo.
3. Seleccione **Ejecutar el control de vencimientos y las alertas**. Marca los lotes caducados y genera alertas. Un mensaje indica cuántos. _(se aplica si: `perm:inventory.adjust`)_
4. Seleccione **Cuarentena**. En la fila del lote. **Liberar** la devuelve a la venta tras revisarla. _(se aplica si: `perm:inventory.quarantine`)_
5. Seleccione **Dar de baja**. Indique cantidad y motivo. Un medicamento controlado requiere un segundo miembro del personal. _(se aplica si: `any(perm:inventory.quarantine | perm:inventory.adjust)`)_
6. Seleccione **Ajustar / daño**. Para daños o conteo erróneo: el cambio puede ser negativo; la pantalla previsualiza **Disponible** después. _(se aplica si: `perm:inventory.adjust`)_
7. Seleccione **Compras**. _(se aplica si: `perm:supplier.read`)_
8. Seleccione **Registrar un aviso de retiro**. Abra primero **Retiros del mercado**. Introduzca los números de lote impresos. Los lotes coincidentes se bloquean en todas las sucursales. _(se aplica si: `perm:recall.manage`)_

## 5. Qué puede variar en su caso

- **Desviación de la cadena de frío** (`perm:inventory.quarantine`): **Registrar temperatura**: una lectura fuera de rango pone el lote en cuarentena (**Fuera del rango de 2–8 °C el lote pasa a cuarentena**).
- **Sin permiso** (`!perm:inventory.adjust`): Los botones no permitidos están ocultos. Avise a un farmacéutico o responsable de cualquier lote caducado o retirado en el estante.

## 6. Qué debe ver si salió bien

Aparece «Guardado»; el estado del lote cambia (cuarentena, bloqueado, caducado) y ya no se puede elegir para venta ni dispensación.

## 7. Corregir, cancelar o revertir

- **Liberar** levanta la cuarentena. Una retirada se levanta con **Levantar el retiro** cuando el proveedor la cierra. Bajas y ajustes son movimientos del diario: uno erróneo se corrige con un ajuste nuevo con motivo, nunca se borra.

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **A reserved lot was blocked (recall, quarantine or expiry). Pick other lots.** | Un lote reservado para una dispensación se bloqueó entre tanto. | Abra la receta y elija otros lotes. |
| **Puede retirar {{n}} como máximo: es todo lo que este lote tiene disponible.** | El ajuste quita más de lo disponible. | Indique una cantidad menor o revise el lote. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-receive-stock`, `p-purchasing`, `p-stock-count`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.

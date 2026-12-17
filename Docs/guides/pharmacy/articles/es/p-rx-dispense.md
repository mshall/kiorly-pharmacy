---
guideId: p-rx-dispense
product: pharmacy
locale: es
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_PHARMACIST_ONLY
personas: [pharmacist, cashier]
lastVerified: origin/main@879d419
---

# Dispensar una receta validada: sustitución, entrega parcial, visto bueno y entrega

## 1. Objetivo

- Quién: El cajero o asistente puede reservar stock y completar tras el visto bueno; solo un farmacéutico decide sustituciones y da el visto bueno.
- Resultado: Se reserva el stock, se registran las comprobaciones de seguridad, un farmacéutico da el visto bueno y se entrega el medicamento con etiquetas impresas.

## 2. Dónde empezar

- Ruta: Prescriptions › All prescriptions
- Acceso directo: `/rx/<prescription id>`
- En teléfono o tableta: La aplicación es web y táctil: abra la misma pantalla en el navegador de un teléfono o tableta.

## 3. Antes de empezar

- La receta está validada (o dispensada parcialmente). No se necesita turno abierto.
- Los medicamentos controlados requieren registrar la identificación de quien retira antes del visto bueno y la entrega.

## 4. Pasos

1. Seleccione **Prescriptions**.
2. Seleccione **Abrir**. Abra la receta validada desde la lista.
3. Elija **Product to dispense**. Mantenga el producto recetado u otro de la lista. Un sustituto requiere la casilla inferior y decisión de un farmacéutico. _(se aplica si: `perm:dispense.create`)_
4. Marque **Patient consents to this substitution (pharmacist decision)** si corresponde. Marque solo tras el acuerdo del paciente. Es una decisión del farmacéutico. _(se aplica si: `perm:dispense.signoff AND state:substitute=true`)_
5. Complete **Cant.**. Para entrega parcial, indique menos que lo restante y complete **Reason for partial fill**. _(se aplica si: `perm:dispense.create`)_
6. Seleccione **Run safety checks and reserve stock**. _(se aplica si: `perm:dispense.create`)_
7. Revise **Safety checks**. Lea cada comprobación. Un resultado bloqueante debe resolverse antes del visto bueno. Un farmacéutico puede usar **Override** en las que lo permiten, con un motivo registrado a su nombre.
8. Seleccione **Save recipient**. Para controlados: elija quién recibe, nombre e identificación de quien retira y guarde. Solo se guardan los últimos 4 caracteres. _(se aplica si: `state:controlled=true`)_
9. Seleccione **Sign off as pharmacist**. _(se aplica si: `perm:dispense.signoff`)_
10. Elija **Forma de pago**. Registre cómo pagó el cliente para los registros de la farmacia. _(se aplica si: `perm:dispense.complete AND state:dispensing=SIGNED_OFF`)_
11. Seleccione **Dispense**. _(se aplica si: `perm:dispense.complete AND state:dispensing=SIGNED_OFF`)_
12. Seleccione **Print labels**. _(se aplica si: `perm:dispense.complete`)_

## 5. Qué puede variar en su caso

- **No es farmacéutico** (`!perm:dispense.signoff`): La tarjeta indica **Only a licensed pharmacist can sign off.**. Un farmacéutico debe dar el visto bueno antes de completar.
- **Dispensada parcialmente** (`state:rx=PARTIALLY_DISPENSED`): El estado es **Partly dispensed** y aparece en **Owed (partial)**. Ábrala luego para dispensar el resto con los mismos pasos.
- **Recetas electrónicas** (`flag:pharmacy.inbound_inbox_erx`): Permitir entregas parciales de recetas electrónicas es un ajuste de la farmacia (**Partial dispensing of e-prescriptions**): permitido, permitido con motivo o no permitido.

## 6. Qué debe ver si salió bien

Aparece la tarjeta «Dispensada» con el recibo y el indicador llega a la última fase; el estado pasa a Dispensada (o Parcial).

## 7. Corregir, cancelar o revertir

- Antes de la entrega, use **Cancelar la dispensación**: se libera el stock reservado y la receta vuelve a la cola. Si un lote reservado se bloqueó (retirada, cuarentena, caducidad), use **Re-pick lots**.
- Tras la entrega no hay deshacer aquí. Las devoluciones se gestionan desde el historial de ventas (vea la guía del recibo).

## 8. Problemas frecuentes

| Qué ve | Causa probable | Siguiente paso seguro |
|---|---|---|
| **The patient must consent to the substitution.** | Se eligió un sustituto sin consentimiento registrado del paciente. | Pregunte al paciente; marque solo si acepta, o vuelva al producto recetado. |
| **Solo un farmacéutico puede decidir una sustitución.** | Solo un farmacéutico puede decidir una sustitución. | Pida al farmacéutico de turno que continúe. |
| **A reserved lot was blocked (recall, quarantine or expiry). Pick other lots.** | Un lote reservado se bloqueó después de reservar. | Use el botón de volver a elegir y seleccione otros lotes. |

## 9. Relacionado, preguntas, versión

- Guías relacionadas: `p-rx-verify`, `p-pos-receipt-return`
- Última verificación sobre: origin/main@879d419 (verificado con el código y los recursos de idioma entregados; captura local sintética solo donde se indica una captura)
- Comentarios: Use el enlace de comentarios del panel de la guía para indicar cualquier diferencia con la pantalla.

> Estas etiquetas se muestran en inglés en pantalla (texto pendiente de revisión nativa): "Prescriptions", "Product to dispense", "Patient consents to this substitution (pharmacist decision)", "Run safety checks and reserve stock", "Safety checks", "Save recipient", "Sign off as pharmacist", "Dispense", "Print labels"

> NEEDS_NATIVE_REVIEW: pasos clínicos, financieros o de consentimiento; traducción automática, debe revisarla un hablante nativo antes de publicarse.

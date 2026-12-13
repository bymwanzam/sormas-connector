import {
    Button,
    ButtonStrip,
    DataTable,
    DataTableBody,
    DataTableCell,
    DataTableColumnHeader,
    DataTableHead,
    DataTableRow,
    SingleSelect,
    SingleSelectOption,
    Tag,
} from '@dhis2/ui'
import classes from '../App.module.css'
import { MEASURES, MEASURES_BY_ID, diseaseLabel } from '../lib/diseases.js'

const TAG_PROPS = {
    ok: { positive: true },
    unsaved: {},
    incomplete: { neutral: true },
    inactive: { neutral: true },
    invalid: { negative: true },
    duplicate: { negative: true },
}

/** A SingleSelect that tolerates a value missing from its options. */
const Select = ({ value, options, onChange, placeholder, filterable }) => (
    <SingleSelect
        dense
        filterable={filterable}
        placeholder={placeholder}
        noMatchText="Nothing matches"
        selected={options.some((o) => o.value === value) ? value : ''}
        onChange={({ selected }) => onChange(selected)}
    >
        {options.map((o) => (
            <SingleSelectOption key={o.value} value={o.value} label={o.label} />
        ))}
    </SingleSelect>
)

const EditRow = ({ rule, diseases, elements, onChange, onDone, onCancel }) => {
    const element = elements.find((e) => e.id === rule.dataElement)
    const cocs = element?.cocs ?? []
    const set = (field, value) => {
        const next = { ...rule, [field]: value }
        if (field === 'dataElement') {
            // A data element with a single category option needs no choice.
            const el = elements.find((e) => e.id === value)
            next.categoryOptionCombo = el?.cocs.length === 1 ? el.cocs[0].id : ''
        }
        onChange(next)
    }
    const complete = rule.disease && rule.measure && rule.dataElement && rule.categoryOptionCombo
    return (
        <DataTableRow>
            <DataTableCell>
                <Select
                    filterable
                    placeholder="Disease"
                    value={rule.disease}
                    options={diseases.map((d) => ({ value: d, label: diseaseLabel(d) }))}
                    onChange={(v) => set('disease', v)}
                />
            </DataTableCell>
            <DataTableCell>
                <Select
                    placeholder="What to count"
                    value={rule.measure}
                    options={MEASURES.map((m) => ({ value: m.id, label: m.label }))}
                    onChange={(v) => set('measure', v)}
                />
            </DataTableCell>
            <DataTableCell>
                <Select
                    filterable
                    placeholder="Data element"
                    value={rule.dataElement}
                    options={elements.map((e) => ({ value: e.id, label: e.name }))}
                    onChange={(v) => set('dataElement', v)}
                />
            </DataTableCell>
            <DataTableCell>
                {cocs.length > 1 ? (
                    <Select
                        placeholder="Category option"
                        value={rule.categoryOptionCombo}
                        options={cocs.map((c) => ({ value: c.id, label: c.name }))}
                        onChange={(v) => set('categoryOptionCombo', v)}
                    />
                ) : (
                    <span className={classes.muted}>{cocs[0]?.name ?? '–'}</span>
                )}
            </DataTableCell>
            <DataTableCell colSpan="2" align="right">
                <ButtonStrip end>
                    <Button small primary disabled={!complete} onClick={onDone}>
                        Done
                    </Button>
                    <Button small onClick={onCancel}>
                        Cancel
                    </Button>
                </ButtonStrip>
            </DataTableCell>
        </DataTableRow>
    )
}

const ViewRow = ({ rule, status, element, onEdit, onRemove, editingOther }) => {
    const measure = MEASURES_BY_ID.get(rule.measure)
    const coc = element?.cocs.find((c) => c.id === rule.categoryOptionCombo)
    return (
        <DataTableRow>
            <DataTableCell>{rule.disease ? diseaseLabel(rule.disease) : '–'}</DataTableCell>
            <DataTableCell>
                {measure?.label ?? rule.measure}
                {measure?.help && <div className={classes.muted}>{measure.help}</div>}
            </DataTableCell>
            <DataTableCell>
                {element?.name ?? <span className={classes.mono}>{rule.dataElement || '–'}</span>}
            </DataTableCell>
            <DataTableCell>
                {coc?.name ?? <span className={classes.mono}>{rule.categoryOptionCombo || '–'}</span>}
            </DataTableCell>
            <DataTableCell>
                <Tag {...TAG_PROPS[status?.kind]}>{status?.label}</Tag>
            </DataTableCell>
            <DataTableCell align="right">
                <ButtonStrip end>
                    <Button small onClick={onEdit} disabled={editingOther}>
                        Edit
                    </Button>
                    <Button small secondary onClick={onRemove} disabled={editingOther}>
                        Remove
                    </Button>
                </ButtonStrip>
            </DataTableCell>
        </DataTableRow>
    )
}

/** Rules as a table; one row at a time can be edited in place. */
export const RuleTable = ({ rules, statuses, diseases, elements, editing, onEdit, onEditChange, onEditDone, onEditCancel, onRemove }) => {
    const elementsById = new Map(elements.map((e) => [e.id, e]))
    return (
        <DataTable>
            <DataTableHead>
                <DataTableRow>
                    <DataTableColumnHeader>SORMAS disease</DataTableColumnHeader>
                    <DataTableColumnHeader>Count</DataTableColumnHeader>
                    <DataTableColumnHeader>DHIS2 data element</DataTableColumnHeader>
                    <DataTableColumnHeader>Category option</DataTableColumnHeader>
                    <DataTableColumnHeader>Status</DataTableColumnHeader>
                    <DataTableColumnHeader />
                </DataTableRow>
            </DataTableHead>
            <DataTableBody>
                {rules.length === 0 && (
                    <DataTableRow>
                        <DataTableCell colSpan="6">
                            No rules yet. Use <strong>Suggest rules</strong> or <strong>Add rule</strong>.
                        </DataTableCell>
                    </DataTableRow>
                )}
                {rules.map((rule) =>
                    editing?.id === rule.id ? (
                        <EditRow
                            key={rule.id}
                            rule={editing}
                            diseases={diseases}
                            elements={elements}
                            onChange={onEditChange}
                            onDone={onEditDone}
                            onCancel={onEditCancel}
                        />
                    ) : (
                        <ViewRow
                            key={rule.id}
                            rule={rule}
                            status={statuses[rule.id]}
                            element={elementsById.get(rule.dataElement)}
                            editingOther={Boolean(editing)}
                            onEdit={() => onEdit(rule)}
                            onRemove={() => onRemove(rule.id)}
                        />
                    )
                )}
            </DataTableBody>
        </DataTable>
    )
}

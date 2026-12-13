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

const TAG_PROPS = {
    linked: { positive: true },
    pending: { neutral: true },
    unsaved: {},
    duplicate: { negative: true },
    invalid: { negative: true },
    unmatched: { negative: true },
}

const UnitPicker = ({ candidates, value, onPick, onCancel }) => {
    const known = candidates.some((c) => c.id === value)
    return (
        <div className={classes.editCell}>
            <SingleSelect
                dense
                filterable
                placeholder="Choose a DHIS2 unit"
                noMatchText="No DHIS2 unit with that name"
                selected={known ? value : ''}
                onChange={({ selected }) => onPick(selected)}
            >
                {candidates.map((c) => (
                    <SingleSelectOption key={c.id} value={c.id} label={c.label} />
                ))}
            </SingleSelect>
            <Button small onClick={onCancel}>
                Cancel
            </Button>
        </div>
    )
}

const MappingRow = ({ row, editing, candidatesFor, onEdit, onChange }) => {
    const { item, draftId, unit, status } = row
    return (
        <DataTableRow>
            <DataTableCell>
                {item.name}
                {item.parentName && <div className={classes.muted}>{item.parentName}</div>}
            </DataTableCell>
            <DataTableCell>
                <span className={classes.mono}>{item.externalID || '–'}</span>
            </DataTableCell>
            <DataTableCell>
                {editing ? (
                    <UnitPicker
                        candidates={candidatesFor(item)}
                        value={draftId}
                        onPick={(id) => onChange(item.uuid, id)}
                        onCancel={() => onEdit(null)}
                    />
                ) : unit ? (
                    <>
                        {unit.label}
                        <div className={`${classes.mono} ${classes.muted}`}>{unit.id}</div>
                    </>
                ) : (
                    <span className={classes.mono}>{draftId || '–'}</span>
                )}
            </DataTableCell>
            <DataTableCell>
                <Tag {...TAG_PROPS[status.kind]}>{status.label}</Tag>
            </DataTableCell>
            <DataTableCell align="right">
                {!editing && (
                    <ButtonStrip end>
                        <Button small onClick={() => onEdit(item.uuid)}>
                            {draftId ? 'Change' : 'Choose'}
                        </Button>
                        {draftId && (
                            <Button small secondary onClick={() => onChange(item.uuid, null)}>
                                Clear
                            </Button>
                        )}
                    </ButtonStrip>
                )}
            </DataTableCell>
        </DataTableRow>
    )
}

/** One row per SORMAS place, with its DHIS2 link and where that link stands. */
export const MappingTable = ({ rows, placeLabel, editingUuid, candidatesFor, onEdit, onChange }) => (
    <DataTable>
        <DataTableHead>
            <DataTableRow>
                <DataTableColumnHeader>SORMAS {placeLabel}</DataTableColumnHeader>
                <DataTableColumnHeader>SORMAS External ID</DataTableColumnHeader>
                <DataTableColumnHeader>DHIS2 organisation unit</DataTableColumnHeader>
                <DataTableColumnHeader>Status</DataTableColumnHeader>
                <DataTableColumnHeader />
            </DataTableRow>
        </DataTableHead>
        <DataTableBody>
            {rows.length === 0 && (
                <DataTableRow>
                    <DataTableCell colSpan="5">No places to show.</DataTableCell>
                </DataTableRow>
            )}
            {rows.map((row) => (
                <MappingRow
                    key={row.item.uuid}
                    row={row}
                    editing={row.item.uuid === editingUuid}
                    candidatesFor={candidatesFor}
                    onEdit={onEdit}
                    onChange={onChange}
                />
            ))}
        </DataTableBody>
    </DataTable>
)

import {
    Button,
    ButtonStrip,
    DataTable,
    DataTableBody,
    DataTableCell,
    DataTableColumnHeader,
    DataTableHead,
    DataTableRow,
    Modal,
    ModalActions,
    ModalContent,
    ModalTitle,
    NoticeBox,
} from '@dhis2/ui'
import { useState } from 'react'
import classes from '../App.module.css'

/** Shows exactly which SORMAS External IDs will change, and asks before changing them. */
export const WriteToSormasModal = ({ changes, placeLabel, onConfirm, onClose }) => {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const overwrites = changes.filter((c) => c.item.externalID).length

    const confirm = async () => {
        setBusy(true)
        setError(null)
        try {
            await onConfirm()
        } catch (e) {
            setError(e)
            setBusy(false)
        }
    }

    return (
        <Modal large position="middle" onClose={busy ? undefined : onClose}>
            <ModalTitle>Write DHIS2 IDs to SORMAS</ModalTitle>
            <ModalContent>
                <p>
                    This sets the <strong>External ID</strong> of {changes.length} SORMAS {placeLabel} to the ID of
                    the linked DHIS2 organisation unit. No other field is changed.
                </p>
                {overwrites > 0 && (
                    <NoticeBox warning title={`${overwrites} existing External IDs will be replaced`}>
                        If SORMAS or another system relies on the current values, check them below before going on.
                    </NoticeBox>
                )}
                <DataTable className={classes.spaced}>
                    <DataTableHead>
                        <DataTableRow>
                            <DataTableColumnHeader>SORMAS {placeLabel}</DataTableColumnHeader>
                            <DataTableColumnHeader>Current External ID</DataTableColumnHeader>
                            <DataTableColumnHeader>New External ID</DataTableColumnHeader>
                            <DataTableColumnHeader>DHIS2 unit</DataTableColumnHeader>
                        </DataTableRow>
                    </DataTableHead>
                    <DataTableBody>
                        {changes.map(({ item, newId, unitName }) => (
                            <DataTableRow key={item.uuid}>
                                <DataTableCell>{item.name}</DataTableCell>
                                <DataTableCell className={classes.mono}>{item.externalID || '–'}</DataTableCell>
                                <DataTableCell className={classes.mono}>{newId}</DataTableCell>
                                <DataTableCell>{unitName}</DataTableCell>
                            </DataTableRow>
                        ))}
                    </DataTableBody>
                </DataTable>
                {error && (
                    <NoticeBox error title="SORMAS did not accept the change" className={classes.spaced}>
                        {error.message}
                    </NoticeBox>
                )}
            </ModalContent>
            <ModalActions>
                <ButtonStrip end>
                    <Button onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button primary loading={busy} onClick={confirm}>
                        Write {changes.length} External IDs
                    </Button>
                </ButtonStrip>
            </ModalActions>
        </Modal>
    )
}

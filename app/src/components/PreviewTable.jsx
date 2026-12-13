import {
    DataTable,
    DataTableBody,
    DataTableCell,
    DataTableColumnHeader,
    DataTableHead,
    DataTableRow,
    Pagination,
    Tag,
} from '@dhis2/ui'
import { useState } from 'react'
import { valueKey } from '../lib/counts.js'

const STATUS = {
    new: { label: 'New', props: { positive: true } },
    change: { label: 'Will change', props: { neutral: true } },
    same: { label: 'Already in DHIS2', props: {} },
    zero: { label: 'No cases', props: {} },
}

/** One row per DHIS2 value: what DHIS2 holds now and what SORMAS counts. */
export const PreviewTable = ({ rows, names }) => {
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(50)
    const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
    const current = Math.min(page, pageCount)
    const shown = rows.slice((current - 1) * pageSize, current * pageSize)
    return (
        <>
            <DataTable>
                <DataTableHead>
                    <DataTableRow>
                        <DataTableColumnHeader>District</DataTableColumnHeader>
                        <DataTableColumnHeader>Data element</DataTableColumnHeader>
                        <DataTableColumnHeader>Category</DataTableColumnHeader>
                        <DataTableColumnHeader align="right">Now in DHIS2</DataTableColumnHeader>
                        <DataTableColumnHeader align="right">From SORMAS</DataTableColumnHeader>
                        <DataTableColumnHeader>Status</DataTableColumnHeader>
                    </DataTableRow>
                </DataTableHead>
                <DataTableBody>
                    {rows.length === 0 && (
                        <DataTableRow>
                            <DataTableCell colSpan="6">Nothing to show.</DataTableCell>
                        </DataTableRow>
                    )}
                    {shown.map((r) => (
                        <DataTableRow key={valueKey(r)}>
                            <DataTableCell>{names.unit(r.orgUnit)}</DataTableCell>
                            <DataTableCell>{names.element(r.dataElement)}</DataTableCell>
                            <DataTableCell>{names.category(r.dataElement, r.categoryOptionCombo)}</DataTableCell>
                            <DataTableCell align="right">{r.current ?? '–'}</DataTableCell>
                            <DataTableCell align="right">{r.value}</DataTableCell>
                            <DataTableCell>
                                <Tag {...STATUS[r.status].props}>{STATUS[r.status].label}</Tag>
                            </DataTableCell>
                        </DataTableRow>
                    ))}
                </DataTableBody>
            </DataTable>
            {rows.length > 50 && (
                <Pagination
                    page={current}
                    pageCount={pageCount}
                    pageSize={pageSize}
                    total={rows.length}
                    onPageChange={setPage}
                    onPageSizeChange={(size) => {
                        setPageSize(size)
                        setPage(1)
                    }}
                />
            )}
        </>
    )
}

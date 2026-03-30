# T-022: Tickets subtab in project settings

## Goal
Move the ticket queue table and progress modal out of the Overview tab into its own "Tickets" subtab in project settings.

## File
`packages/app/src/components/project-settings.tsx`

## Changes

### 1. Add "tickets" to the SettingsTab type
```
type SettingsTab = 'overview' | 'tickets' | 'context'
```

### 2. Add tab button
Add a third tab button between Overview and Context in the tab bar (lines 163-184), labeled "Tickets", following the same pattern as the existing buttons.

### 3. Move ticket queue + progress modal to new tab
Cut the following sections from the Overview tab and render them inside a new `{settingsTab === 'tickets' && (...)}` block:

- **Ticket Queue section** (lines 294-339): the label, table, and empty state
- **Progress Modal** (lines 341-354): the modal overlay with progress log
- **Associated state**: `ticketQueue` query, `progressTicketId` state, `progressData` query remain where they are (they're already at component top level)

### 4. Remove from Overview
Delete the Ticket Queue and Progress Modal sections from the Overview tab. Nothing replaces them — Overview keeps project name, directory, ports, dev server controls, and action buttons.

## Result
Project settings has three tabs: Overview | Tickets | Context. The ticket queue table with progress viewing lives entirely in the Tickets tab.

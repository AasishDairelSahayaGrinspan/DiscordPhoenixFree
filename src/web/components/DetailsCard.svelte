<script lang="ts">
    import type { Snippet } from "svelte";

    interface Props {
        title: string;
        description?: string;
        status?: string;
        filled?: boolean;
        open?: boolean;
        children: Snippet;
    }

    let { title, description, status, filled = false, open = false, children }: Props = $props();
</script>

<details class:filled {open}>
    <summary>
        <span class="title">{title}</span>
        {#if description}
            <small class="description">{description}</small>
        {/if}
        {#if status}
            <span class="status-pill" aria-live="polite">{status}</span>
        {/if}
    </summary>
    <div class="content">
        {@render children()}
    </div>
</details>

<style>
    details {
        overflow-wrap: anywhere;
        border: 1px solid var(--border);
        border-radius: 0.75rem;
        background: var(--panel-subtle);
        transition: border-color 140ms ease;
    }

    details:hover {
        border-color: var(--border-strong);
    }

    summary {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem 0.75rem;
        padding: 0.85rem 1rem;
        border-radius: inherit;
        font-weight: 600;
        font-size: 0.925rem;
        cursor: pointer;
        list-style: none;
    }

    summary::-webkit-details-marker {
        display: none;
    }

    .description {
        width: 100%;
        color: var(--muted);
        font-weight: 400;
        font-size: 0.825rem;
    }

    .status-pill {
        margin-inline-start: auto;
        padding: 0.2rem 0.6rem;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--surface);
        color: var(--muted);
        font-size: 0.75rem;
        font-weight: 600;
    }

    .content {
        display: grid;
        gap: 0.75rem;
        padding: 0 1rem 1rem;
        font-size: 0.875rem;
        line-height: 1.55;
    }

    .filled {
        border: 1px solid var(--border);
        border-radius: 1rem;
        background: var(--surface-glass);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        box-shadow: var(--shadow-sm);
    }

    .filled summary {
        display: grid;
        grid-template-columns: 1fr auto;
        align-content: center;
        column-gap: 1rem;
        row-gap: 0.15rem;
        padding: 1rem 1.25rem;
    }

    .filled summary::after {
        content: "";
        grid-column: 2;
        grid-row: 1 / 3;
        align-self: center;
        width: 0.45rem;
        height: 0.45rem;
        border: solid var(--muted);
        border-width: 0 1.75px 1.75px 0;
        transform: rotate(45deg);
        transition: transform 150ms ease;
    }

    .filled[open] > summary::after {
        transform: rotate(225deg);
    }

    .filled .title {
        font-size: 1rem;
        line-height: 1.4;
        font-weight: 600;
        letter-spacing: -0.01em;
    }

    .filled .description {
        grid-column: 1;
        margin: 0;
    }

    .filled .content {
        padding: 0.25rem 1.25rem 1.25rem;
    }
</style>

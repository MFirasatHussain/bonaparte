# Pennywise

Tracks shared expenses in a CSV file.

    node src/cli.js report expenses.csv
    node src/cli.js report expenses.csv --month 2024-03
    node src/cli.js split expenses.csv --people 3

## Options

| Option | Default | What it does |
|---|---|---|
| `--month` | all | Only count one month, as `YYYY-MM` |
| `--people` | 2 | How many people share the total |
| `--sort` | amount | Order of the report: `amount` or `name` |

## Categories

food, rent, fun, other

"""项目级 Git 采集配置及独立的历史比较补充证据。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0010_git_settings"
down_revision = "0009_ai_settings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    value = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")
    op.add_column(
        "projects", sa.Column("git_version", sa.BigInteger(), nullable=False, server_default="0")
    )
    op.add_column("projects", sa.Column("git_settings", value))
    op.create_table(
        "git_supplements",
        sa.Column("comparison_id", sa.Uuid(), sa.ForeignKey("comparisons.id"), primary_key=True),
        sa.Column("report", value, nullable=False),
        sa.Column("summary", value, nullable=False),
    )


def downgrade() -> None:
    op.drop_table("git_supplements")
    op.drop_column("projects", "git_settings")
    op.drop_column("projects", "git_version")

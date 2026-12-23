"""比较报告与个人提问，状态和重投沿用 jobs/outbox。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0008_ai_requests"
down_revision = "0007_apk_download"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_requests",
        sa.Column("job_id", sa.Uuid(), sa.ForeignKey("jobs.id"), primary_key=True),
        sa.Column("comparison_id", sa.Uuid(), sa.ForeignKey("comparisons.id"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("question", sa.String(1000)),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("result", sa.JSON().with_variant(postgresql.JSONB(), "postgresql")),
    )
    op.create_index("ix_ai_requests_comparison_id", "ai_requests", ["comparison_id"])


def downgrade() -> None:
    op.drop_table("ai_requests")

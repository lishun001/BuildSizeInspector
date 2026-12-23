"""全实例 AI 设置和单独授权。旧实例在第一次修改前沿用部署配置。"""

import sqlalchemy as sa
from alembic import op

revision = "0009_ai_settings"
down_revision = "0008_ai_requests"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("can_manage_ai", sa.Boolean(), nullable=False, server_default=sa.false())
    )
    op.add_column(
        "ai_requests",
        sa.Column("settings_version", sa.BigInteger(), nullable=False, server_default="0"),
    )
    table = op.create_table(
        "ai_settings",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("version", sa.BigInteger(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("automatic", sa.Boolean(), nullable=False),
        sa.Column("base_url", sa.String(512), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("key_ciphertext", sa.Text()),
        sa.CheckConstraint("id = 1", name="ck_ai_settings_singleton"),
    )
    op.bulk_insert(
        table, [dict(id=1, version=0, enabled=False, automatic=True, base_url="", model="")]
    )


def downgrade() -> None:
    op.drop_table("ai_settings")
    op.drop_column("ai_requests", "settings_version")
    op.drop_column("users", "can_manage_ai")

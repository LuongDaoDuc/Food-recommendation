from recipe_app.config import logger


try:
    from surprise import Dataset, PredictionImpossible, Reader, SVD

    SURPRISE_AVAILABLE = True
except ImportError:
    SURPRISE_AVAILABLE = False
    PredictionImpossible = type(
        'PredictionImpossible', (Exception,), {}
    )
    SVD, Dataset, Reader = None, None, None
    logger.warning(
        "Python library 'surprise' not found. "
        "Collaborative filtering may be degraded."
    )


__all__ = [
    "Dataset", "PredictionImpossible", "Reader", "SURPRISE_AVAILABLE", "SVD"
]

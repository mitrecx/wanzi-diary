class ApiError(Exception):
    def __init__(self, code, message, status=400, **details):
        self.code = code
        self.message = message
        self.status = status
        self.details = details

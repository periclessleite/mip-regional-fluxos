"""Gera os fluxos territoriais a partir do sistema inter-regional formatado."""

import argparse
import hashlib
import json
import math
from pathlib import Path

from openpyxl import load_workbook


REGIOES = 9
SETORES = 38
COMPONENTES_DEMANDA = 5


def ler_matriz(aba, colunas_por_destino):
    aba.reset_dimensions()
    linhas = list(aba.iter_rows(min_row=1, max_row=344, max_col=2 + REGIOES * colunas_por_destino, values_only=True))
    if len(linhas) != 344:
        raise ValueError(f"{aba.title}: esperado cabeçalho e 342 linhas de setores.")

    regioes = [linhas[0][2 + r * colunas_por_destino] for r in range(REGIOES)]
    if any(not isinstance(nome, str) or not nome.strip() for nome in regioes) or len(set(regioes)) != REGIOES:
        raise ValueError(f"{aba.title}: nomes regionais ausentes ou repetidos.")

    setores = [' '.join(str(linhas[2 + k][1]).split()) for k in range(SETORES)]
    if len(set(setores)) != SETORES or any(not s or s == 'None' for s in setores):
        raise ValueError(f"{aba.title}: setores ausentes ou repetidos.")
    if colunas_por_destino == SETORES:
        for destino in range(REGIOES):
            cabecalho = [' '.join(str(v).split()) for v in linhas[1][2 + destino * SETORES:2 + (destino + 1) * SETORES]]
            if cabecalho != setores:
                raise ValueError(f"{aba.title}: setores das colunas não correspondem às linhas.")

    matriz = [[[0.0 for _ in range(SETORES)] for _ in range(REGIOES)] for _ in range(REGIOES)]
    for origem in range(REGIOES):
        for setor in range(SETORES):
            linha = linhas[2 + origem * SETORES + setor]
            if ' '.join(str(linha[1]).split()) != setores[setor]:
                raise ValueError(f"{aba.title}: ordem de setores inválida na linha {3 + origem * SETORES + setor}.")
            if setor == 0 and str(linha[0]).strip() != regioes[origem].strip():
                raise ValueError(f"{aba.title}: ordem regional inválida na linha {3 + origem * SETORES}.")
            for destino in range(REGIOES):
                inicio = 2 + destino * colunas_por_destino
                bloco = linha[inicio:inicio + colunas_por_destino]
                if len(bloco) != colunas_por_destino or any(not isinstance(v, (float, int)) or isinstance(v, bool) or not math.isfinite(v) for v in bloco):
                    raise ValueError(f"{aba.title}: valor ausente ou inválido em origem {origem + 1}, setor {setor + 1}, destino {destino + 1}.")
                matriz[origem][destino][setor] = math.fsum(bloco)
    return regioes, setores, matriz


def gerar(arquivo):
    livro = load_workbook(arquivo, read_only=True, data_only=True)
    try:
        regioes, setores, intermediario = ler_matriz(livro['Z interregional'], SETORES)
        regioes_final, setores_final, demanda_final = ler_matriz(livro['Demanda Final'], COMPONENTES_DEMANDA)
        if regioes_final != regioes or setores_final != setores:
            raise ValueError('As abas de transações e demanda final não usam a mesma classificação.')
        return {
            'year': 2018,
            'unit': 'R$ milhões correntes',
            'regions': regioes,
            'sectors': setores,
            'intermediate': intermediario,
            'finalDemand': demanda_final,
            'source': {
                'filename': Path(arquivo).name,
                'sha256': hashlib.sha256(Path(arquivo).read_bytes()).hexdigest(),
                'sheets': ['Z interregional', 'Demanda Final'],
                'description': 'Sistema inter-regional de insumo-produto de Sergipe, 2018',
            },
        }
    finally:
        livro.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('planilha', help='Arquivo XLSX do sistema inter-regional formatado')
    parser.add_argument('--saida', default='data/flows.json', help='Caminho do arquivo JSON gerado')
    args = parser.parse_args()
    dados = gerar(args.planilha)
    destino = Path(args.saida)
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_text(json.dumps(dados, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n', encoding='utf-8')
    print(f'Fluxos gerados em {destino}: 9 territórios, 38 setores e 81 pares de origem e destino.')


if __name__ == '__main__':
    main()
